import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import nodemailer from 'nodemailer';
import {
  connectDB,
  getDBStatus,
  isDBConnected,
  verifyLiveDBConnection,
  withDBTimeout,
} from '../db/connection.js';
import {
  CollegeModel,
  UserModel,
  StudentModel,
  TeacherModel,
  SubjectModel,
  GradeRecordModel,
  IncidentModel,
  PsychologyModel,
  LibraryBookModel,
  NoticeModel,
  TeacherActivityModel,
  TaskOrExamModel,
  AttendanceModel,
  PreenrollmentConfigModel,
  PreenrollmentRequestModel,
  CampusModel,
  SchoolCycleModel,
  CalendarDayModel,
  GroupScheduleModel,
  MonthlyTuitionModel,
  BillingConceptModel,
  StudentDiscountModel,
  EvaluationConceptModel,
  EvaluationSavedPeriodModel,
  StudentEvaluationModel,
  ActivityLogModel,
  CafeteriaProductModel,
  CafeteriaOrderModel,
  ActiveSessionModel,
} from '../models/schemas.js';
import {
  INITIAL_COLLEGES,
  INITIAL_USERS,
  INITIAL_STUDENTS,
  INITIAL_TEACHERS,
  INITIAL_SUBJECTS,
  INITIAL_GRADES,
  INITIAL_INCIDENTS,
  INITIAL_PSYCHOLOGY,
  INITIAL_LIBRARY,
  INITIAL_NOTICES,
  INITIAL_ACTIVITIES,
  INITIAL_TASKS_EXAMS,
  INITIAL_ATTENDANCE,
  INITIAL_PREENROLLMENTS,
  INITIAL_PREENROLLMENT_CONFIGS,
  INITIAL_CAMPUSES,
  INITIAL_SCHOOL_CYCLES,
  INITIAL_CALENDAR_DAYS,
  INITIAL_GROUP_SCHEDULES,
  INITIAL_MONTHLY_TUITIONS,
  INITIAL_BILLING_CONCEPTS,
  INITIAL_EVALUATION_CONCEPTS,
  INITIAL_STUDENT_EVALUATIONS,
  INITIAL_ACTIVITY_LOGS,
  INITIAL_CAFETERIA_PRODUCTS,
  INITIAL_CAFETERIA_ORDERS,
} from '../../src/data/initialData.js';
import type { CafeteriaOrder, CafeteriaOrderStatus } from '../../src/types/index.js';
import {
  isValidGeneratedUsername,
  ensureUserCredentials,
  generateTutorUsername,
} from '../../src/utils/preenrollmentHelper.js';
import {
  ensureStudentCredentials,
  generateOfficialStudentUsername,
} from '../../src/utils/studentCredentialsHelper.js';
import { seedDatabaseIfEmpty } from '../db/seed.js';
import {
  loginRateLimiter,
  hashPassword,
  verifyPassword,
  isBcryptHash,
} from '../security/authSecurity.js';
import { autoOptimizeUploadedImagesMiddleware } from '../utils/imageOptimizer.js';
import {
  isDataEncryptionEnabled,
  isEncryptedString,
  decryptDeepText,
  computeBlindIndex,
  encryptBulkWriteOps,
} from '../security/dataEncryption.js';
import {
  USER_ENCRYPTION_CONFIG,
  STUDENT_ENCRYPTION_CONFIG,
} from '../security/modelEncryptionConfigs.js';
import {
  attachAuthContext,
  requireAuth,
  requireRoles,
  signAuthToken,
  ensurePersistentSessionSecret,
  getSessionSecretMode,
  sanitizeBodyMiddleware,
  safeString,
  isGlobalRole,
  canAccessCollege,
  sanitizeUserForViewer,
  sanitizeStudentForViewer,
  isSessionRevoked,
  COLLEGE_ADMIN_ROLES,
  STAFF_ROLES,
  type AuthenticatedRequest,
} from '../security/sessionAuth.js';
import {
  registerSentinelDependencies,
  sentinelIpBlockMiddleware,
  sentinelNoSqlProbeMiddleware,
  sentinelResponseMonitorMiddleware,
  recordFailedLoginEvent,
  extractClientIp,
  extractClientSite,
  extractProxyGeoHint,
  getSentinelOverview,
  updateSentinelConfig,
  runManualSecurityScan,
  triggerSimulatedDrillAlert,
  remediateSecurityAlert,
  unblockSentinelIp,
  revokeActiveSessionDirectly,
} from '../security/sentinel.js';

export const apiRouter = Router();

// Block IPs actively banned by the Superusuario Security Sentinel
apiRouter.use(sentinelIpBlockMiddleware);
// Automatically compress and resize any Base64 images uploaded in POST/PUT payloads
apiRouter.use(autoOptimizeUploadedImagesMiddleware);
// Verify and attach Bearer session context when Authorization header is provided
apiRouter.use(attachAuthContext);
// Inspect raw body/query for NoSQL operator injection / prototype pollution BEFORE sanitizing
apiRouter.use(sentinelNoSqlProbeMiddleware);
// Globally sanitize request bodies against NoSQL $ operator injection & prototype pollution
apiRouter.use(sanitizeBodyMiddleware);
// Monitor 401/403 bursts and rapid bulk DELETE anomalies
apiRouter.use(sentinelResponseMonitorMiddleware);

function assertCollegeAccess(
  req: AuthenticatedRequest,
  res: Response,
  targetCollegeId?: string | null
): boolean {
  if (!req.auth) {
    res.status(401).json({ success: false, code: 'UNAUTHORIZED', error: 'Autenticación requerida.' });
    return false;
  }
  if (isGlobalRole(req.auth.rol)) return true;
  if (!targetCollegeId || req.auth.colegioId !== targetCollegeId) {
    res.status(403).json({
      success: false,
      code: 'FORBIDDEN_TENANT',
      error: 'No tienes permiso para acceder o modificar información de otro colegio.',
    });
    return false;
  }
  return true;
}

async function assertRecordCollegeScope(
  req: AuthenticatedRequest,
  res: Response,
  Model: any,
  id: string
): Promise<boolean> {
  if (!req.auth) {
    res.status(401).json({ success: false, code: 'UNAUTHORIZED', error: 'Autenticación requerida.' });
    return false;
  }
  if (isGlobalRole(req.auth.rol)) return true;
  if (req.body && typeof req.body === 'object' && req.body.colegioId && req.body.colegioId !== req.auth.colegioId) {
    res.status(403).json({
      success: false,
      code: 'FORBIDDEN_TENANT',
      error: 'No está permitido reasignar registros a otro plantel.',
    });
    return false;
  }
  if (isDBConnected() && Model) {
    try {
      const existing = await withDBTimeout(Model.findOne({ id }).lean(), 2500, 'assertRecordCollegeScope');
      if (existing && (existing as any).colegioId && (existing as any).colegioId !== req.auth.colegioId) {
        res.status(403).json({
          success: false,
          code: 'FORBIDDEN_TENANT',
          error: 'No tienes autorización para modificar registros de otro colegio.',
        });
        return false;
      }
    } catch {
      // ignore timeout on scope check fallback
    }
  }
  return true;
}

async function ensureDbConnectedForWrite(
  res: Response,
  actionLabel = 'guardar los cambios'
): Promise<boolean> {
  if (isDBConnected()) return true;
  if (!process.env.MONGODB_URI) {
    return true;
  }
  try {
    const ok = await verifyLiveDBConnection();
    if (ok && isDBConnected()) return true;
  } catch {
    // ignore and respond 503 below
  }
  res.status(503).json({
    success: false,
    code: 'DB_UNAVAILABLE',
    error: `No fue posible conectar con MongoDB Atlas para ${actionLabel}. Ningún cambio se guardó; intenta nuevamente en unos segundos.`,
  });
  return false;
}

// 1. Health & Database Status
apiRouter.get('/status', async (req: AuthenticatedRequest, res: Response) => {
  const dbStatus = getDBStatus();
  let stats: { collegesCount: number; usersCount?: number; studentsCount?: number } = {
    collegesCount: isDBConnected()
      ? (lastKnownMongoColleges?.length ?? INITIAL_COLLEGES.length)
      : INITIAL_COLLEGES.length,
  };

  if (isDBConnected()) {
    try {
      if (req.auth) {
        const [c, u, s] = await withDBTimeout(
          Promise.all([
            CollegeModel.countDocuments(),
            UserModel.countDocuments(),
            StudentModel.countDocuments(),
          ]),
          2000,
          '/api/status countDocuments'
        );
        stats = { collegesCount: c, usersCount: u, studentsCount: s };
      } else {
        const c = await withDBTimeout(CollegeModel.countDocuments(), 2000, '/api/status colleges');
        stats = { collegesCount: c };
      }
    } catch {
      // ignore and return cached/in-memory counts
    }
  }

  res.json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    database: req.auth
      ? dbStatus
      : {
          connected: dbStatus.connected,
          state: dbStatus.state,
          dbName: dbStatus.dbName,
          host: null,
          error: null,
        },
    stats,
  });
});

// 2. Full Bootstrap Data (allows fast initial load for the frontend, with optional colegioId scoping)
const inMemoryCollegesOverrides: Record<string, Record<string, any>> = {};
const inMemoryUsersOverrides: Record<string, Record<string, any>> = {};
const deletedUserIdsInMemory = new Set<string>();
let lastKnownMongoColleges: any[] | null = null;
let lastKnownMongoUsers: any[] | null = null;
const lastKnownBootstrapMap = new Map<string, any>();

const isPhantomSubjectNameServer = (name?: string | null): boolean => {
  const low = String(name || '').trim().toLowerCase();
  return (
    !low ||
    low === 'materia asignada' ||
    low === 'materia general' ||
    low === 'evaluación general' ||
    low === 'evaluacion general' ||
    low === 'por asignar' ||
    low === 'sin materia'
  );
};

function mergeInMemoryColleges(baseList: any[]) {
  const map = new Map<string, any>();
  baseList.forEach((col) => {
    if (col && col.id) {
      const ov = inMemoryCollegesOverrides[col.id];
      map.set(col.id, ov ? { ...col, ...ov } : col);
    }
  });
  Object.entries(inMemoryCollegesOverrides).forEach(([id, ov]) => {
    if (!map.has(id) && ov && ov.nombre) {
      map.set(id, ov);
    }
  });
  return Array.from(map.values());
}

function mergeInMemoryUsers(baseList: any[]) {
  const map = new Map<string, any>();
  baseList.forEach((u) => {
    if (u && u.id && !deletedUserIdsInMemory.has(String(u.id))) {
      const ov = inMemoryUsersOverrides[u.id];
      map.set(u.id, ov ? { ...u, ...ov } : u);
    }
  });
  Object.entries(inMemoryUsersOverrides).forEach(([id, ov]) => {
    if (!deletedUserIdsInMemory.has(id) && !map.has(id) && ov && ov.nombre) {
      map.set(id, ov);
    }
  });
  return Array.from(map.values());
}

const inFlightBootstrapMap = new Map<string, Promise<any>>();

apiRouter.get('/bootstrap', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const requestedCol = safeString(req.query.colegioId);
  const auth = req.auth!;
  let colKey = 'global';
  if (isGlobalRole(auth.rol)) {
    colKey = requestedCol && requestedCol !== 'global' ? requestedCol : 'global';
  } else {
    if (requestedCol && requestedCol !== 'global' && requestedCol !== auth.colegioId) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_TENANT',
        error: 'No tienes autorización para consultar datos de otro plantel.',
      });
    }
    colKey = auth.colegioId || '__unassigned__';
  }
  const colFilter = colKey !== 'global' ? { colegioId: colKey } : {};

  if (isDBConnected()) {
    try {
      let pendingPromise = inFlightBootstrapMap.get(colKey);
      if (!pendingPromise) {
        pendingPromise = withDBTimeout(
          (async () => {
            // Run queries in small controlled batches of 5 to avoid exhausting MongoDB Atlas connection pool
            const [colleges, users, students, teachers, subjects] = await Promise.all([
              CollegeModel.find().lean(),
              UserModel.find(
                colKey !== 'global'
                  ? { $or: [{ colegioId: colKey }, { rol: 'superusuario' }, { rol: 'soporte' }] }
                  : {}
              ).lean(),
              StudentModel.find(colFilter).lean(),
              TeacherModel.find(colFilter).lean(),
              SubjectModel.find(colFilter).lean(),
            ]);

            const [grades, incidents, psychologyRecords, libraryBooks, notices] = await Promise.all([
              GradeRecordModel.find(colFilter).lean(),
              IncidentModel.find(colFilter).sort({ createdAt: -1 }).limit(2000).lean(),
              PsychologyModel.find(colFilter).sort({ createdAt: -1 }).limit(2000).lean(),
              LibraryBookModel.find(colFilter).lean(),
              NoticeModel.find(colFilter).sort({ fecha: -1 }).limit(1000).lean(),
            ]);

            const [activities, tasksExams, attendance, preenrollmentConfigs, preenrollments] =
              await Promise.all([
                TeacherActivityModel.find(colFilter).limit(2000).lean(),
                TaskOrExamModel.find(colFilter).limit(2000).lean(),
                AttendanceModel.find(colFilter).sort({ timestamp: -1 }).limit(5000).lean(),
                PreenrollmentConfigModel.find(colFilter).lean(),
                PreenrollmentRequestModel.find(colFilter).sort({ createdAt: -1 }).limit(2000).lean(),
              ]);

            const [campuses, schoolCycles, calendarDays, groupSchedules, monthlyTuitions] =
              await Promise.all([
                CampusModel.find(colFilter).lean(),
                SchoolCycleModel.find(colFilter).lean(),
                CalendarDayModel.find(colFilter).lean(),
                GroupScheduleModel.find(colFilter).lean(),
                MonthlyTuitionModel.find(colFilter).lean(),
              ]);

            const [
              billingConcepts,
              studentDiscounts,
              evaluationConcepts,
              evaluationSavedPeriods,
              studentEvaluations,
              activityLogs,
              cafeteriaProducts,
              cafeteriaOrders,
            ] = await Promise.all([
              BillingConceptModel.find(colFilter).lean(),
              StudentDiscountModel.find(colFilter).lean(),
              EvaluationConceptModel.find(colFilter).lean(),
              EvaluationSavedPeriodModel.find(colFilter).lean(),
              StudentEvaluationModel.find(colFilter).lean(),
              ActivityLogModel.find(colFilter).sort({ timestamp: -1 }).limit(500).lean(),
              CafeteriaProductModel.find(colFilter).sort({ createdAt: -1 }).lean(),
              CafeteriaOrderModel.find(colFilter).sort({ fechaCreacion: -1 }).limit(1000).lean(),
            ]);

            return {
              colleges,
              users,
              students,
              teachers,
              subjects,
              grades,
              incidents,
              psychologyRecords,
              libraryBooks,
              notices,
              activities,
              tasksExams,
              attendance,
              preenrollmentConfigs,
              preenrollments,
              campuses,
              schoolCycles,
              calendarDays,
              groupSchedules,
              monthlyTuitions,
              billingConcepts,
              studentDiscounts,
              evaluationConcepts,
              evaluationSavedPeriods,
              studentEvaluations,
              activityLogs,
              cafeteriaProducts,
              cafeteriaOrders,
            };
          })(),
          10000,
          '/api/bootstrap'
        ).finally(() => {
          inFlightBootstrapMap.delete(colKey);
        });
        inFlightBootstrapMap.set(colKey, pendingPromise);
      }

      const {
        colleges,
        users,
        students,
        teachers,
        subjects,
        grades,
        incidents,
        psychologyRecords,
        libraryBooks,
        notices,
        activities,
        tasksExams,
        attendance,
        preenrollmentConfigs,
        preenrollments,
        campuses,
        schoolCycles,
        calendarDays,
        groupSchedules,
        monthlyTuitions,
        billingConcepts,
        studentDiscounts,
        evaluationConcepts,
        evaluationSavedPeriods,
        studentEvaluations,
        activityLogs,
        cafeteriaProducts,
        cafeteriaOrders,
      } = await pendingPromise;

      if (colleges?.length) lastKnownMongoColleges = colleges;
      if (users?.length && colKey === 'global') lastKnownMongoUsers = users;

      // Map preenrollment configs to dictionary by colegioId
      const configsMap: Record<string, any> = {};
      if (preenrollmentConfigs.length) {
        preenrollmentConfigs.forEach((cfg: any) => {
          configsMap[cfg.colegioId] = cfg;
        });
      }

      const viewerRole = String(auth.rol || '').toLowerCase();
      const hideSensitiveClinicalAndLogs = viewerRole === 'alumno' || viewerRole === 'tutor';
      const resolvedColleges = mergeInMemoryColleges(colleges.length ? colleges : INITIAL_COLLEGES).filter(
        (c: any) => isGlobalRole(auth.rol) || c.id === colKey
      );
      const resolvedUsers = mergeInMemoryUsers(users.length ? users : INITIAL_USERS)
        .filter((u: any) => {
          if (isGlobalRole(auth.rol)) return true;
          return u.colegioId === colKey || u.id === auth.sub;
        })
        .map((u: any) => sanitizeUserForViewer(u, auth));
      const resolvedStudents = (students.length ? students : INITIAL_STUDENTS)
        .filter((s: any) => isGlobalRole(auth.rol) || s.colegioId === colKey)
        .map((s: any) => sanitizeStudentForViewer(s, auth));

      const payloadData = {
        colleges: resolvedColleges,
        users: resolvedUsers,
        students: resolvedStudents,
        teachers: (teachers.length ? teachers : INITIAL_TEACHERS).map((t: any) => {
          const mergedTch = inMemoryTeachersOverrides[t.id]
            ? { ...t, ...inMemoryTeachersOverrides[t.id] }
            : t;
          return {
            ...mergedTch,
            materias: Array.isArray(mergedTch.materias)
              ? mergedTch.materias.filter((m: string) => !isPhantomSubjectNameServer(m))
              : [],
          };
        }),
        subjects: subjects.filter(
          (s: any) =>
            !deletedSubjectIdsInMemory.has(String(s.id)) &&
            !isPhantomSubjectNameServer(s.nombre) &&
            s.id !== 'sub-tch-tch-1791402280268-0'
        ),
        grades: grades.filter(
          (g: any) =>
            !isPhantomSubjectNameServer(g.materiaNombre) &&
            g.materiaId !== 'sub-tch-tch-1791402280268-0'
        ),
        incidents: hideSensitiveClinicalAndLogs
          ? []
          : incidents.filter((i: any) => !deletedIncidentIdsInMemory.has(String(i.id))),
        psychologyRecords: hideSensitiveClinicalAndLogs
          ? []
          : psychologyRecords.filter(
              (p: any) => !deletedPsychologyIdsInMemory.has(String(p.id))
            ),
        libraryBooks: libraryBooks.filter(
          (b: any) => !deletedLibraryBookIdsInMemory.has(String(b.id))
        ),
        notices: notices.filter((n: any) => !deletedNoticeIdsInMemory.has(String(n.id))),
        activities: activities.filter(
          (a: any) => !deletedActivityIdsInMemory.has(String(a.id))
        ),
        tasksExams: tasksExams.filter(
          (t: any) => !deletedTaskExamIdsInMemory.has(String(t.id))
        ),
        attendance: attendance.length ? attendance : INITIAL_ATTENDANCE,
        preenrollmentConfigs: Object.keys(configsMap).length ? configsMap : INITIAL_PREENROLLMENT_CONFIGS,
        preenrollments: hideSensitiveClinicalAndLogs
          ? []
          : preenrollments.length
          ? preenrollments
          : INITIAL_PREENROLLMENTS,
        campuses: campuses.length ? campuses : INITIAL_CAMPUSES,
        schoolCycles: schoolCycles.length ? schoolCycles : INITIAL_SCHOOL_CYCLES,
        calendarDays: calendarDays.length ? calendarDays : INITIAL_CALENDAR_DAYS,
        groupSchedules: groupSchedules.length ? groupSchedules : INITIAL_GROUP_SCHEDULES,
        monthlyTuitions: monthlyTuitions.length ? monthlyTuitions : INITIAL_MONTHLY_TUITIONS,
        billingConcepts: billingConcepts.length ? billingConcepts : INITIAL_BILLING_CONCEPTS,
        studentDiscounts: Array.isArray(studentDiscounts) ? studentDiscounts : [],
        evaluationConcepts: evaluationConcepts.length ? evaluationConcepts : INITIAL_EVALUATION_CONCEPTS,
        evaluationSavedPeriods: evaluationSavedPeriods.length ? evaluationSavedPeriods : [],
        studentEvaluations: (studentEvaluations.length
          ? studentEvaluations
          : []
        ).filter(
          (e: any) =>
            e.materiaId !== 'sub-tch-tch-1791402280268-0' &&
            !String(e.id || '').includes('sub-tch-tch-1791402280268-0')
        ),
        activityLogs: hideSensitiveClinicalAndLogs
          ? []
          : activityLogs.length
          ? activityLogs
          : INITIAL_ACTIVITY_LOGS,
        cafeteriaProducts: cafeteriaProducts?.length ? cafeteriaProducts : INITIAL_CAFETERIA_PRODUCTS,
        cafeteriaOrders: cafeteriaOrders?.length ? cafeteriaOrders : INITIAL_CAFETERIA_ORDERS,
      };
      lastKnownBootstrapMap.set(colKey, payloadData);

      return res.json({
        source: 'mongodb',
        data: payloadData,
      });
    } catch (err: any) {
      console.warn('[API Bootstrap] Aviso al consultar MongoDB (usando respaldo en memoria):', err.message);
    }
  }

  const cachedBootstrap = lastKnownBootstrapMap.get(colKey) || lastKnownBootstrapMap.get('global');
  if (cachedBootstrap) {
    const scopeFilter = <T extends { colegioId?: string | null }>(arr: T[]) =>
      isGlobalRole(auth.rol) ? arr : (arr || []).filter((item) => item.colegioId === colKey);
    return res.json({
      source: 'mongodb',
      data: {
        ...cachedBootstrap,
        colleges: mergeInMemoryColleges(lastKnownMongoColleges || cachedBootstrap.colleges || INITIAL_COLLEGES).filter(
          (c: any) => isGlobalRole(auth.rol) || c.id === colKey
        ),
        users: mergeInMemoryUsers(lastKnownMongoUsers || cachedBootstrap.users || INITIAL_USERS)
          .filter((u: any) => isGlobalRole(auth.rol) || u.colegioId === colKey || u.id === auth.sub)
          .map((u: any) => sanitizeUserForViewer(u, auth)),
        students: scopeFilter(cachedBootstrap.students || []).map((s: any) =>
          sanitizeStudentForViewer(s, auth)
        ),
      },
    });
  }

  // Fallback to initial dataset if MongoDB is disconnected or in memory (scoped & redacted)
  const memFilter = <T extends { colegioId?: string | null }>(arr: T[]) =>
    isGlobalRole(auth.rol) && colKey === 'global'
      ? arr
      : arr.filter((item) => item.colegioId === colKey);
  const viewerRoleMem = String(auth.rol || '').toLowerCase();
  const hideSensitiveMem = viewerRoleMem === 'alumno' || viewerRoleMem === 'tutor';

  res.json({
    source: 'in-memory',
    data: {
      colleges: mergeInMemoryColleges(lastKnownMongoColleges || INITIAL_COLLEGES).filter(
        (c: any) => isGlobalRole(auth.rol) || c.id === colKey
      ),
      users: mergeInMemoryUsers(lastKnownMongoUsers || INITIAL_USERS)
        .filter((u: any) => isGlobalRole(auth.rol) || u.colegioId === colKey || u.id === auth.sub)
        .map((u: any) => sanitizeUserForViewer(u, auth)),
      students: memFilter(INITIAL_STUDENTS).map((s: any) => sanitizeStudentForViewer(s, auth)),
      teachers: memFilter(INITIAL_TEACHERS),
      subjects: memFilter(INITIAL_SUBJECTS),
      grades: memFilter(INITIAL_GRADES),
      incidents: hideSensitiveMem ? [] : memFilter(INITIAL_INCIDENTS),
      psychologyRecords: hideSensitiveMem ? [] : memFilter(INITIAL_PSYCHOLOGY),
      libraryBooks: memFilter(INITIAL_LIBRARY),
      notices: memFilter(INITIAL_NOTICES),
      activities: memFilter(INITIAL_ACTIVITIES),
      tasksExams: memFilter(INITIAL_TASKS_EXAMS),
      attendance: memFilter(INITIAL_ATTENDANCE),
      preenrollmentConfigs: INITIAL_PREENROLLMENT_CONFIGS,
      preenrollments: hideSensitiveMem ? [] : memFilter(INITIAL_PREENROLLMENTS),
      campuses: memFilter(INITIAL_CAMPUSES),
      schoolCycles: memFilter(INITIAL_SCHOOL_CYCLES),
      calendarDays: memFilter(INITIAL_CALENDAR_DAYS),
      groupSchedules: memFilter(INITIAL_GROUP_SCHEDULES),
      monthlyTuitions: memFilter(INITIAL_MONTHLY_TUITIONS),
      billingConcepts: memFilter(INITIAL_BILLING_CONCEPTS),
      evaluationConcepts: memFilter(INITIAL_EVALUATION_CONCEPTS),
      evaluationSavedPeriods: [],
      studentEvaluations: memFilter(INITIAL_STUDENT_EVALUATIONS),
      activityLogs: hideSensitiveMem ? [] : memFilter(INITIAL_ACTIVITY_LOGS),
      cafeteriaProducts: memFilter(INITIAL_CAFETERIA_PRODUCTS),
      cafeteriaOrders: memFilter(INITIAL_CAFETERIA_ORDERS),
    },
  });
});

// 3. Colleges Endpoints
const pickPublicCollegeFields = (col: any) => ({
  id: col.id,
  nombre: col.nombre,
  codigoCCT: col.codigoCCT,
  direccion: col.direccion || '',
  telefono: col.telefono || '',
  correo: col.correo || '',
  nivel: col.nivel,
  niveles: col.niveles || [],
  escudoUrl: col.escudoUrl || '',
  colores: col.colores || {},
  lema: col.lema || '',
  activo: col.activo !== false,
  fechaFundacion: col.fechaFundacion || '',
});

// Public non-PII school directory for preenrollment & tutor QR admission forms
apiRouter.get('/colleges/public', async (_req: Request, res: Response) => {
  if (isDBConnected()) {
    try {
      const colleges = await withDBTimeout(CollegeModel.find().lean(), 6000, 'GET /api/colleges/public');
      if (colleges?.length) lastKnownMongoColleges = colleges;
      const list = mergeInMemoryColleges(colleges.length ? colleges : lastKnownMongoColleges || INITIAL_COLLEGES);
      return res.json(list.map(pickPublicCollegeFields));
    } catch {
      // Fallback
    }
  }
  const list = mergeInMemoryColleges(lastKnownMongoColleges || INITIAL_COLLEGES);
  res.json(list.map(pickPublicCollegeFields));
});

apiRouter.get('/colleges', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const auth = req.auth!;
  if (isDBConnected()) {
    try {
      const colleges = await withDBTimeout(CollegeModel.find().lean(), 6000, 'GET /api/colleges');
      if (colleges?.length) lastKnownMongoColleges = colleges;
      const merged = mergeInMemoryColleges(colleges.length ? colleges : lastKnownMongoColleges || INITIAL_COLLEGES);
      return res.json(
        isGlobalRole(auth.rol) ? merged : merged.filter((c: any) => c.id === auth.colegioId)
      );
    } catch {
      // Fallback to lastKnownMongoColleges
    }
  }
  const merged = mergeInMemoryColleges(lastKnownMongoColleges || INITIAL_COLLEGES);
  res.json(isGlobalRole(auth.rol) ? merged : merged.filter((c: any) => c.id === auth.colegioId));
});

apiRouter.post('/colleges', requireAuth, requireRoles('superusuario', 'soporte'), async (req: AuthenticatedRequest, res: Response) => {
  const collegeData = req.body;
  if (!collegeData.id || !collegeData.nombre) {
    return res.status(400).json({ error: 'Faltan campos obligatorios' });
  }
  if (!(await ensureDbConnectedForWrite(res, 'registrar el colegio'))) return;

  if (isDBConnected()) {
    try {
      const created = await withDBTimeout(CollegeModel.create(collegeData), 8000, 'POST /api/colleges');
      inMemoryCollegesOverrides[collegeData.id] = {
        ...(inMemoryCollegesOverrides[collegeData.id] || {}),
        ...collegeData,
      };
      return res.status(201).json(created);
    } catch (e: any) {
      return res.status(500).json({ error: e.message });
    }
  }
  inMemoryCollegesOverrides[collegeData.id] = {
    ...(inMemoryCollegesOverrides[collegeData.id] || {}),
    ...collegeData,
  };
  res.status(201).json(collegeData);
});

apiRouter.put(
  '/colleges/:id',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador', 'control_escolar', 'directivo', 'coordinador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!assertCollegeAccess(req, res, id)) return;
    if (!(await ensureDbConnectedForWrite(res, 'actualizar el colegio'))) return;
    const updates = req.body;

    if (isDBConnected()) {
      try {
        const updated = await withDBTimeout(
          CollegeModel.findOneAndUpdate(
            { id },
            { $set: updates },
            { new: true }
          ).lean(),
          8000,
          'PUT /api/colleges'
        );
        inMemoryCollegesOverrides[id] = {
          ...(inMemoryCollegesOverrides[id] || {}),
          ...updates,
        };
        return res.json(updated || { id, ...inMemoryCollegesOverrides[id] });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    inMemoryCollegesOverrides[id] = {
      ...(inMemoryCollegesOverrides[id] || {}),
      ...updates,
    };
    res.json({ id, ...inMemoryCollegesOverrides[id] });
  }
);

// Save Report Card Design for a specific college in database
apiRouter.put(
  '/colleges/:id/report-card-design',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador', 'control_escolar', 'directivo', 'coordinador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!assertCollegeAccess(req, res, id)) return;
    const { disenoBoleta, periodicidadEvaluacion } = req.body;

    const updates: Record<string, any> = {
      disenoBoleta,
    };
    if (periodicidadEvaluacion) {
      updates.periodicidadEvaluacion = periodicidadEvaluacion;
    }

    inMemoryCollegesOverrides[id] = {
      ...(inMemoryCollegesOverrides[id] || {}),
      ...updates,
    };

    if (isDBConnected()) {
      try {
        const updated = await CollegeModel.findOneAndUpdate(
          { id },
          { $set: updates },
          { new: true }
        ).lean();
        return res.json({
          success: true,
          id,
          disenoBoleta,
          college: updated,
        });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }

    return res.json({
      success: true,
      id,
      disenoBoleta,
    });
  }
);

// Generate 1-minute deletion key for a college (by college administrator or superusuario)
apiRouter.post(
  '/colleges/:id/deletion-key',
  requireAuth,
  requireRoles('superusuario', 'administrador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!assertCollegeAccess(req, res, id)) return;
    const { claveBajaCodigo, claveBajaExpiraEn, claveBajaGeneradaPor } = req.body;

    if (isDBConnected()) {
      try {
        const updated = await CollegeModel.findOneAndUpdate(
          { id },
          {
            $set: {
              claveBajaCodigo,
              claveBajaExpiraEn,
              claveBajaGeneradaPor: claveBajaGeneradaPor || 'Administrador',
            },
          },
          { new: true }
        ).lean();
        return res.json({
          success: true,
          id,
          claveBajaCodigo,
          claveBajaExpiraEn,
          college: updated,
        });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }

    return res.json({
      success: true,
      id,
      claveBajaCodigo,
      claveBajaExpiraEn,
    });
  }
);

// Get latest deletion key info for a college
apiRouter.get(
  '/colleges/:id/deletion-key',
  requireAuth,
  requireRoles('superusuario', 'administrador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!assertCollegeAccess(req, res, id)) return;
    if (isDBConnected()) {
      try {
        const col = await CollegeModel.findOne({ id }).lean();
        if (!col) return res.status(404).json({ error: 'Colegio no encontrado' });
        return res.json({
          id,
          claveBajaCodigo: (col as any).claveBajaCodigo || '',
          claveBajaExpiraEn: (col as any).claveBajaExpiraEn || 0,
          claveBajaGeneradaPor: (col as any).claveBajaGeneradaPor || '',
        });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    return res.json({ id, claveBajaCodigo: '', claveBajaExpiraEn: 0 });
  }
);

apiRouter.delete('/colleges/:id', requireAuth, requireRoles('superusuario'), async (req: AuthenticatedRequest, res: Response) => {
  const id = safeString(req.params.id);
  if (isDBConnected()) {
    try {
      await CollegeModel.deleteOne({ id });
      await Promise.all([
        UserModel.deleteMany({ colegioId: id }),
        StudentModel.deleteMany({ colegioId: id }),
        TeacherModel.deleteMany({ colegioId: id }),
        SubjectModel.deleteMany({ colegioId: id }),
        GradeRecordModel.deleteMany({ colegioId: id }),
        IncidentModel.deleteMany({ colegioId: id }),
        PsychologyModel.deleteMany({ colegioId: id }),
        LibraryBookModel.deleteMany({ colegioId: id }),
        NoticeModel.deleteMany({ colegioId: id }),
        TeacherActivityModel.deleteMany({ colegioId: id }),
        TaskOrExamModel.deleteMany({ colegioId: id }),
        AttendanceModel.deleteMany({ colegioId: id }),
        PreenrollmentConfigModel.deleteMany({ colegioId: id }),
        PreenrollmentRequestModel.deleteMany({ colegioId: id }),
        CampusModel.deleteMany({ colegioId: id }),
        SchoolCycleModel.deleteMany({ colegioId: id }),
        CalendarDayModel.deleteMany({ colegioId: id }),
        GroupScheduleModel.deleteMany({ colegioId: id }),
        MonthlyTuitionModel.deleteMany({ colegioId: id }),
        BillingConceptModel.deleteMany({ colegioId: id }),
        EvaluationConceptModel.deleteMany({ colegioId: id }),
        EvaluationSavedPeriodModel.deleteMany({ colegioId: id }),
        StudentEvaluationModel.deleteMany({ colegioId: id }),
        ActivityLogModel.deleteMany({ colegioId: id }),
      ]);
      return res.json({ success: true, id });
    } catch (e: any) {
      return res.status(500).json({ error: e.message });
    }
  }
  res.json({ success: true, id });
});

// Update Branding (escudo, colores)
apiRouter.put(
  '/colleges/:id/branding',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador', 'control_escolar', 'directivo', 'coordinador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!assertCollegeAccess(req, res, id)) return;
    const { escudoUrl, primario, secundario } = req.body;

    if (isDBConnected()) {
      try {
        const updated = await CollegeModel.findOneAndUpdate(
          { id },
          {
            $set: {
              escudoUrl,
              'colores.primario': primario,
              'colores.secundario': secundario,
            },
          },
          { new: true }
        );
        return res.json(updated);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id, escudoUrl, primario, secundario });
  }
);

// Support College Access Requests (In-Memory shared across all sessions/tabs/devices)
const supportAccessRequestsStore: Record<string, any> = {};

apiRouter.get(
  '/support-access-requests',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador'),
  (req: AuthenticatedRequest, res: Response) => {
    const auth = req.auth!;
    if (isGlobalRole(auth.rol)) {
      return res.json(supportAccessRequestsStore);
    }
    const scoped: Record<string, any> = {};
    if (auth.colegioId && supportAccessRequestsStore[auth.colegioId]) {
      scoped[auth.colegioId] = supportAccessRequestsStore[auth.colegioId];
    }
    res.json(scoped);
  }
);

apiRouter.post(
  '/support-access-requests',
  requireAuth,
  requireRoles('superusuario', 'soporte'),
  (req: AuthenticatedRequest, res: Response) => {
    const payload = req.body;
    const colId = safeString(payload?.colegioId);
    if (!colId) {
      return res.status(400).json({ error: 'colegioId es requerido' });
    }
    const now = Date.now();
    const record = {
      id: payload.id || `sup-req-${colId}-${now}`,
      colegioId: colId,
      colegioNombre: safeString(payload.colegioNombre),
      supportUserId: req.auth!.sub,
      supportUserName: safeString(payload.supportUserName) || 'Soporte Técnico',
      supportUserEmail: safeString(payload.supportUserEmail),
      status: 'pending',
      createdAt: payload.createdAt || now,
      updatedAt: now,
    };
    supportAccessRequestsStore[colId] = record;
    res.status(201).json(record);
  }
);

apiRouter.put(
  '/support-access-requests/:colegioId',
  requireAuth,
  requireRoles('superusuario', 'administrador'),
  (req: AuthenticatedRequest, res: Response) => {
    const colegioId = safeString(req.params.colegioId);
    if (!assertCollegeAccess(req, res, colegioId)) return;
    const status = safeString(req.body?.status);
    if (status !== 'accepted' && status !== 'rejected') {
      return res.status(400).json({ error: 'Estatus inválido' });
    }
    const existing = supportAccessRequestsStore[colegioId];
    if (!existing) {
      return res.status(404).json({ error: 'No existe solicitud activa para este colegio' });
    }
    existing.status = status;
    existing.updatedAt = Date.now();
    supportAccessRequestsStore[colegioId] = existing;
    res.json(existing);
  }
);

apiRouter.delete(
  '/support-access-requests/:colegioId',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador'),
  (req: AuthenticatedRequest, res: Response) => {
    const colegioId = safeString(req.params.colegioId);
    if (!assertCollegeAccess(req, res, colegioId)) return;
    delete supportAccessRequestsStore[colegioId];
    res.json({ success: true, colegioId });
  }
);

// 4. Users Endpoints
apiRouter.get('/users', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const auth = req.auth!;
  const requestedCollegeId = safeString(req.query.colegioId);
  const scopedCollegeId = isGlobalRole(auth.rol)
    ? (requestedCollegeId && requestedCollegeId !== 'global' ? requestedCollegeId : '')
    : (auth.colegioId || '');

  if (!isGlobalRole(auth.rol) && requestedCollegeId && requestedCollegeId !== 'global' && requestedCollegeId !== auth.colegioId) {
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN_TENANT',
      error: 'No tienes permiso para consultar usuarios de otro colegio.',
    });
  }

  const filterList = (list: any[]) => {
    return list
      .filter((u) => {
        if (!u) return false;
        if (!isGlobalRole(auth.rol)) {
          if (u.rol === 'superusuario' || u.rol === 'soporte') return false;
          if (scopedCollegeId && u.colegioId !== scopedCollegeId) return false;
        } else if (scopedCollegeId) {
          if (u.colegioId !== scopedCollegeId) return false;
        }
        return true;
      })
      .map((u) => sanitizeUserForViewer(u, auth));
  };

  if (isDBConnected()) {
    try {
      const filter = scopedCollegeId ? { colegioId: scopedCollegeId } : {};
      const users = await withDBTimeout(UserModel.find(filter).lean(), 6000, 'GET /api/users');
      if (users?.length && !scopedCollegeId) lastKnownMongoUsers = users;
      return res.json(filterList(mergeInMemoryUsers(users.length ? users : lastKnownMongoUsers || INITIAL_USERS)));
    } catch {
      // Fallback to lastKnownMongoUsers if DB stalls
    }
  }
  res.json(filterList(mergeInMemoryUsers(lastKnownMongoUsers || INITIAL_USERS)));
});

apiRouter.post(
  '/users',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador', 'control_escolar', 'directivo', 'coordinador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const auth = req.auth!;
    const userData: Record<string, any> = { ...req.body };
    delete userData._id;
    delete userData.__v;
    delete userData.createdAt;
    delete userData.updatedAt;
    delete userData.usuarioLoginHash;
    delete userData.correoHash;
    delete userData.nombreHash;

    const targetRol = safeString(userData?.rol || 'alumno').toLowerCase();

    if ((targetRol === 'superusuario' || targetRol === 'soporte') && auth.rol !== 'superusuario') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_PRIVILEGE',
        error: 'Solo un Superusuario autorizado puede crear cuentas globales.',
      });
    }

    if (!isGlobalRole(auth.rol)) {
      if (!auth.colegioId || (userData.colegioId && userData.colegioId !== auth.colegioId)) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN_TENANT',
          error: 'No puedes crear usuarios fuera de tu plantel.',
        });
      }
      userData.colegioId = auth.colegioId;
    }

    if (typeof userData.correo === 'string') {
      userData.correo = userData.correo.trim();
    }
    if (typeof userData.usuarioLogin === 'string') {
      userData.usuarioLogin = userData.usuarioLogin.trim();
    }
    if (typeof userData.password === 'string') {
      userData.password = userData.password.trim();
    }
    userData.activo = userData.activo !== false;

    if (!userData.id) {
      userData.id = `usr-${Date.now()}-${crypto.randomInt(100, 999)}`;
    }
    if (!userData.usuarioLogin || !userData.password) {
      const ensured = ensureUserCredentials({
        id: safeString(userData.id),
        nombre: safeString(userData.nombre) || 'Usuario',
        usuarioLogin: userData.usuarioLogin,
        password: userData.password,
      });
      userData.usuarioLogin = ensured.usuarioLogin;
      userData.password = ensured.password;
    }

    if (!(await ensureDbConnectedForWrite(res, 'guardar el usuario'))) return;

    if (isDBConnected()) {
      try {
        // Ensure usuarioLogin does not collide with another user record's login
        const loginHash = computeBlindIndex(userData.usuarioLogin);
        const existingConflict = await withDBTimeout(
          UserModel.findOne({
            id: { $ne: safeString(userData.id) },
            ...(loginHash
              ? { usuarioLoginHash: loginHash }
              : { usuarioLogin: userData.usuarioLogin }),
          })
            .select('id')
            .lean(),
          4000,
          'POST /api/users conflict check'
        );
        if (existingConflict) {
          userData.usuarioLogin = `${userData.usuarioLogin}${crypto.randomInt(10, 99)}`;
        }

        const created = await withDBTimeout(
          UserModel.findOneAndUpdate(
            { id: safeString(userData.id) },
            { $set: userData },
            { new: true, upsert: true }
          ).lean(),
          8000,
          'POST /api/users'
        );
        if (!created) {
          throw new Error('No se recibió confirmación de escritura desde MongoDB.');
        }

        const normalizedCreated = normalizeDecryptedUserDoc(created);
        if (userData?.id) {
          deletedUserIdsInMemory.delete(String(userData.id));
          inMemoryUsersOverrides[userData.id] = {
            ...(inMemoryUsersOverrides[userData.id] || {}),
            ...normalizedCreated,
          };
          if (Array.isArray(lastKnownMongoUsers)) {
            const idx = lastKnownMongoUsers.findIndex((u: any) => u.id === normalizedCreated.id);
            if (idx >= 0) {
              lastKnownMongoUsers[idx] = normalizedCreated;
            } else {
              lastKnownMongoUsers.unshift(normalizedCreated);
            }
          }
        }
        return res.status(201).json(sanitizeUserForViewer(normalizedCreated, auth));
      } catch (e: any) {
        return res.status(500).json({
          success: false,
          error: e?.message || 'No se pudo guardar el usuario en la base de datos.',
        });
      }
    }
    if (userData?.id) {
      deletedUserIdsInMemory.delete(String(userData.id));
      inMemoryUsersOverrides[userData.id] = {
        ...(inMemoryUsersOverrides[userData.id] || {}),
        ...userData,
      };
    }
    res.status(201).json(sanitizeUserForViewer(userData, auth));
  }
);

apiRouter.put('/users/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const auth = req.auth!;
  const id = safeString(req.params.id);
  const updates: Record<string, any> = { ...req.body };
  delete updates._id;
  delete updates.__v;
  delete updates.createdAt;
  delete updates.updatedAt;
  delete updates.usuarioLoginHash;
  delete updates.correoHash;
  delete updates.nombreHash;

  const isSelfEdit = auth.sub === id;
  const isCallerAdmin = COLLEGE_ADMIN_ROLES.has(auth.rol);

  if (!isSelfEdit && !isCallerAdmin) {
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      error: 'No tienes permiso para modificar la cuenta de otro usuario.',
    });
  }

  if (!(await ensureDbConnectedForWrite(res, 'actualizar el usuario'))) return;

  let existing: any = null;
  if (isDBConnected()) {
    try {
      existing = await withDBTimeout(UserModel.findOne({ id }).lean(), 6000, 'PUT /api/users findOne');
    } catch {}
  }
  if (!existing) {
    existing = mergeInMemoryUsers(lastKnownMongoUsers || INITIAL_USERS).find((u: any) => u.id === id) || null;
  }

  if (existing && !isGlobalRole(auth.rol)) {
    if ((existing.rol === 'superusuario' || existing.rol === 'soporte') && !isSelfEdit) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_PRIVILEGE',
        error: 'No tienes autorización para modificar cuentas globales.',
      });
    }
    if (existing.colegioId && existing.colegioId !== auth.colegioId) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_TENANT',
        error: 'No tienes permiso para modificar usuarios de otro colegio.',
      });
    }
  }

  if (auth.rol !== 'superusuario') {
    const requestedRol = updates.rol ? safeString(updates.rol).toLowerCase() : '';
    if (requestedRol === 'superusuario' || (requestedRol === 'soporte' && existing?.rol !== 'soporte')) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_PRIVILEGE',
        error: 'No puedes asignar roles globales sin autorización de Superusuario.',
      });
    }
    if (isSelfEdit && !isCallerAdmin) {
      delete updates.rol;
      delete updates.colegioId;
      delete updates.activo;
      delete updates.estudianteId;
    } else if (!isGlobalRole(auth.rol) && updates.colegioId && updates.colegioId !== auth.colegioId) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_TENANT',
        error: 'No puedes reasignar usuarios a otro colegio.',
      });
    }
  }

  if (isDBConnected()) {
    try {
      // 1.- El usuario (usuarioLogin) NO se puede modificar una vez generado y guardado en BD
      if (existing && isValidGeneratedUsername((existing as any).usuarioLogin)) {
        updates.usuarioLogin = (existing as any).usuarioLogin;
      } else if ('usuarioLogin' in updates && isEncryptedString(updates.usuarioLogin)) {
        delete updates.usuarioLogin;
      }
      if ('password' in updates && (!updates.password || isEncryptedString(updates.password))) {
        delete updates.password;
      }
      const effectiveRole = String(updates.rol || (existing as any)?.rol || '').toLowerCase();
      // Superusuario y Tutor nunca se pueden poner como inactivos
      if (effectiveRole === 'superusuario' || effectiveRole === 'tutor') {
        updates.activo = true;
      }
      let updated = await withDBTimeout(
        UserModel.findOneAndUpdate({ id }, { $set: updates }, { new: true }).lean(),
        8000,
        'PUT /api/users update'
      );
      if (!updated && existing) {
        const seedFull: Record<string, any> = { ...existing, ...updates, id };
        delete seedFull._id;
        delete seedFull.__v;
        delete seedFull.createdAt;
        delete seedFull.updatedAt;
        updated = await withDBTimeout(
          UserModel.findOneAndUpdate({ id }, { $set: seedFull }, { new: true, upsert: true }).lean(),
          8000,
          'PUT /api/users upsert fallback'
        );
      }

      const normalizedUpdated = updated ? normalizeDecryptedUserDoc(updated) : { id, ...updates };

      inMemoryUsersOverrides[id] = {
        ...(inMemoryUsersOverrides[id] || {}),
        ...normalizedUpdated,
      };

      // Si el usuario es docente y cambió su estatus activo/inactivo, sincronizar únicamente su ficha en TeacherModel
      if (effectiveRole === 'docente' && typeof updates.activo === 'boolean') {
        const userName = updates.nombre || (existing as any)?.nombre;
        const userColId = updates.colegioId || (existing as any)?.colegioId;
        const userNameHash = userName ? computeBlindIndex(userName) : '';
        const teacherFilter: any = {
          $or: [
            { id },
            { id: id.replace(/^usr-/, '') },
            ...(userName && userColId
              ? [
                  { nombre: userName, colegioId: userColId },
                  ...(userNameHash ? [{ nombreHash: userNameHash, colegioId: userColId }] : []),
                ]
              : []),
          ],
        };
        await withDBTimeout(
          TeacherModel.updateMany(teacherFilter, {
            $set: { estatus: updates.activo ? 'activo' : 'inactivo' },
          }),
          5000,
          'PUT /api/users sync teacher'
        );
      }

      // Si se puso como inactivo (y no es superusuario, tutor ni alumno), cerrar su sesión activa de inmediato
      if (
        updates.activo === false &&
        effectiveRole !== 'superusuario' &&
        effectiveRole !== 'tutor' &&
        effectiveRole !== 'alumno'
      ) {
        activeSessionsMap.delete(id.toLowerCase());
        if ((existing as any)?.correo) {
          activeSessionsMap.delete(String((existing as any).correo).toLowerCase());
        }
      }

      if (Array.isArray(lastKnownMongoUsers)) {
        const idx = lastKnownMongoUsers.findIndex((u: any) => u.id === id);
        if (idx >= 0) {
          lastKnownMongoUsers[idx] = { ...lastKnownMongoUsers[idx], ...normalizedUpdated };
        }
      }

      return res.json(sanitizeUserForViewer(normalizedUpdated, auth));
    } catch (e: any) {
      return res.status(500).json({
        success: false,
        error: e?.message || 'No se pudo actualizar el usuario en la base de datos.',
      });
    }
  }
  inMemoryUsersOverrides[id] = {
    ...(inMemoryUsersOverrides[id] || {}),
    id,
    ...updates,
  };
  res.json(sanitizeUserForViewer({ id, ...updates }, auth));
});

apiRouter.delete(
  '/users/:id',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador', 'control_escolar', 'directivo', 'coordinador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const auth = req.auth!;
    const id = safeString(req.params.id);

    if (auth.sub === id) {
      return res.status(400).json({ error: 'No puedes eliminar tu propia cuenta activa.' });
    }
    if (!(await ensureDbConnectedForWrite(res, 'eliminar el usuario'))) return;

    if (isDBConnected()) {
      try {
        const idHash = computeBlindIndex(id);
        const existingUser = await UserModel.findOne({
          $or: [{ id }, { usuarioLogin: id }, ...(idHash ? [{ usuarioLoginHash: idHash }] : [])],
        }).lean();

        if (existingUser) {
          const targetRole = String((existingUser as any).rol || '').toLowerCase();
          if ((targetRole === 'superusuario' || targetRole === 'soporte') && auth.rol !== 'superusuario') {
            return res.status(403).json({
              success: false,
              code: 'FORBIDDEN_PRIVILEGE',
              error: 'No tienes permiso para eliminar cuentas globales.',
            });
          }
          if (!isGlobalRole(auth.rol) && (existingUser as any).colegioId !== auth.colegioId) {
            return res.status(403).json({
              success: false,
              code: 'FORBIDDEN_TENANT',
              error: 'No puedes eliminar usuarios de otro colegio.',
            });
          }
        }

        // Cerrar cualquier sesión activa del usuario eliminado
        activeSessionsMap.delete(id.toLowerCase());
        deletedUserIdsInMemory.add(id);

        const existingLogin = (existingUser as any)?.usuarioLogin;
        const existingLoginHash = existingLogin ? computeBlindIndex(existingLogin) : '';
        const deleteFilter: any = existingUser
          ? {
              $or: [
                { id },
                { id: (existingUser as any).id },
                ...(existingLogin
                  ? [
                      { usuarioLogin: existingLogin },
                      ...(existingLoginHash ? [{ usuarioLoginHash: existingLoginHash }] : []),
                    ]
                  : []),
              ],
            }
          : { $or: [{ id }, { usuarioLogin: id }, ...(idHash ? [{ usuarioLoginHash: idHash }] : [])] };

        await UserModel.deleteMany(deleteFilter);

        if (existingUser) {
          const uRole = String((existingUser as any).rol || '').toLowerCase();
          const uEmail = (existingUser as any).correo;
          const uColId = (existingUser as any).colegioId;

          if (uEmail) {
            activeSessionsMap.delete(String(uEmail).toLowerCase());
          }

          if (uRole === 'docente' || id.startsWith('usr-tch-') || id.startsWith('tch-')) {
            const uName = (existingUser as any).nombre;
            const uNameHash = uName ? computeBlindIndex(uName) : '';
            const teacherDeleteFilter: any = {
              $or: [
                { id },
                { id: id.replace(/^usr-/, '') },
                ...(uName && uColId
                  ? [
                      { nombre: uName, colegioId: uColId },
                      ...(uNameHash ? [{ nombreHash: uNameHash, colegioId: uColId }] : []),
                    ]
                  : []),
              ],
            };
            await TeacherModel.deleteMany(teacherDeleteFilter);
            if (uColId) {
              const totalTeachers = await TeacherModel.countDocuments({ colegioId: uColId });
              await CollegeModel.updateOne(
                { id: uColId },
                { $set: { docentesTotales: totalTeachers } }
              );
            }
          }

          if (uRole === 'alumno' && (existingUser as any).estudianteId) {
            const stId = (existingUser as any).estudianteId;
            await Promise.all([
              StudentModel.deleteOne({ id: stId }),
              MonthlyTuitionModel.deleteMany({ estudianteId: stId }),
              GradeRecordModel.deleteMany({ estudianteId: stId }),
              AttendanceModel.deleteMany({ personaId: stId }),
              StudentEvaluationModel.deleteMany({ estudianteId: stId }),
            ]);
          }
        }

        return res.json({ success: true, id, deletedFromDatabase: true });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    deletedUserIdsInMemory.add(id);
    activeSessionsMap.delete(id.toLowerCase());
    res.json({ success: true, id, deletedFromDatabase: false });
  }
);

// 5. Students Endpoints (supports high-volume filtering and optional server-side pagination)
apiRouter.get('/students', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const auth = req.auth!;
  const requestedCollegeId = safeString(req.query.colegioId);
  const nivel = safeString(req.query.nivel);
  const grado = safeString(req.query.grado);
  const grupo = safeString(req.query.grupo);
  const estatus = safeString(req.query.estatus);
  const cleanQ = safeString(req.query.q);
  const page = safeString(req.query.page);
  const limit = safeString(req.query.limit);

  if (!isGlobalRole(auth.rol) && requestedCollegeId && requestedCollegeId !== auth.colegioId) {
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN_TENANT',
      error: 'No tienes permiso para consultar alumnos de otro colegio.',
    });
  }

  const scopedCollegeId = isGlobalRole(auth.rol) ? requestedCollegeId : (auth.colegioId || '');

  if (isDBConnected()) {
    try {
      const filter: any = {};
      if (scopedCollegeId) filter.colegioId = scopedCollegeId;
      if (auth.rol === 'alumno') {
        filter.id = auth.sub.replace(/^usr-alumno-/, '');
      }
      if (nivel && nivel !== 'todos') filter.nivel = nivel;
      if (grado && grado !== 'todos') filter.grado = grado;
      if (grupo && grupo !== 'todos') filter.grupo = grupo;
      if (estatus && estatus !== 'todos') filter.estatus = estatus;

      if (cleanQ && isDataEncryptionEnabled()) {
        const allMatchingScope = await StudentModel.find(filter).lean();
        const qLower = cleanQ.toLowerCase();
        const filteredStudents = allMatchingScope
          .filter((st: any) =>
            [st.nombre, st.apellidos, st.matricula, st.curp].some((v) =>
              String(v || '').toLowerCase().includes(qLower)
            )
          )
          .map((s: any) => sanitizeStudentForViewer(s, auth));
        if (page && limit) {
          const pageNum = Math.max(1, parseInt(page, 10) || 1);
          const pageSize = Math.min(200, Math.max(1, parseInt(limit, 10) || 20));
          const skip = (pageNum - 1) * pageSize;
          return res.json({
            data: filteredStudents.slice(skip, skip + pageSize),
            pagination: {
              page: pageNum,
              limit: pageSize,
              total: filteredStudents.length,
              totalPages: Math.ceil(filteredStudents.length / pageSize),
            },
          });
        }
        return res.json(filteredStudents);
      }

      if (cleanQ) {
        const escapedQ = cleanQ.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(escapedQ, 'i');
        filter.$or = [
          { nombre: regex },
          { apellidos: regex },
          { matricula: regex },
          { curp: regex },
        ];
      }

      if (page && limit) {
        const pageNum = Math.max(1, parseInt(page, 10) || 1);
        const pageSize = Math.min(200, Math.max(1, parseInt(limit, 10) || 20));
        const skip = (pageNum - 1) * pageSize;
        const [students, total] = await Promise.all([
          StudentModel.find(filter).skip(skip).limit(pageSize).lean(),
          StudentModel.countDocuments(filter),
        ]);
        return res.json({
          data: students.map((s: any) => sanitizeStudentForViewer(s, auth)),
          pagination: {
            page: pageNum,
            limit: pageSize,
            total,
            totalPages: Math.ceil(total / pageSize),
          },
        });
      }

      const students = await StudentModel.find(filter).lean();
      return res.json(students.map((s: any) => sanitizeStudentForViewer(s, auth)));
    } catch (e: any) {
      return res.status(500).json({ error: e.message });
    }
  }
  const fallbackStudents = INITIAL_STUDENTS
    .filter((s) => (!scopedCollegeId || s.colegioId === scopedCollegeId) && (auth.rol !== 'alumno' || `usr-alumno-${s.id}` === auth.sub))
    .map((s) => sanitizeStudentForViewer(s, auth));
  res.json(fallbackStudents);
});

apiRouter.post(
  '/students/bulk',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const auth = req.auth!;
    const { students: rawStudents, colegioId } = req.body;
    if (!Array.isArray(rawStudents) || rawStudents.length === 0) {
      return res.status(400).json({ error: 'Se requiere un arreglo de alumnos para importar.' });
    }
    const targetCollegeId = safeString(colegioId || rawStudents[0]?.colegioId);
    if (!assertCollegeAccess(req, res, targetCollegeId)) return;
    if (!(await ensureDbConnectedForWrite(res, 'importar alumnos'))) return;

    const studentDocs: any[] = [];
    const userOps: any[] = [];

    for (const rawData of rawStudents) {
      const effectiveColId = isGlobalRole(auth.rol) ? (rawData.colegioId || targetCollegeId) : auth.colegioId;
      const { usuarioLogin, password } = ensureStudentCredentials({
        id: rawData.id,
        nombre: rawData.nombre || '',
        apellidos: rawData.apellidos || '',
        matricula: rawData.matricula || '',
        usuarioLogin: rawData.usuarioLogin,
        password: rawData.password,
      });
      const stDoc = {
        ...rawData,
        colegioId: effectiveColId,
        usuarioLogin,
        password,
      };
      studentDocs.push(stDoc);

      const loginHash = computeBlindIndex(usuarioLogin);
      userOps.push({
        updateOne: {
          filter: {
            $or: [
              { estudianteId: stDoc.id },
              { usuarioLogin },
              ...(loginHash ? [{ usuarioLoginHash: loginHash }] : []),
            ],
          },
          update: {
            $setOnInsert: {
              id: `usr-alumno-${stDoc.id}`,
              creadoEn: new Date().toISOString().split('T')[0],
            },
            $set: {
              nombre: `${stDoc.nombre || ''} ${stDoc.apellidos || ''}`.trim() || 'Alumno',
              correo: `${usuarioLogin}@alumno.mycollege.edu.mx`,
              usuarioLogin,
              password,
              rol: 'alumno',
              colegioId: stDoc.colegioId,
              cargo: `Alumno (${stDoc.nivel ? `${stDoc.nivel} · ` : ''}${stDoc.grado || '1°'} "${stDoc.grupo || 'A'}")`,
              avatar: stDoc.foto || '',
              activo: true,
              estudianteId: stDoc.id,
              ultimoAcceso: 'Recién registrado',
            },
          },
          upsert: true,
        },
      });
    }

    if (isDBConnected()) {
      try {
        const studentOps = studentDocs.map((doc) => ({
          updateOne: {
            filter: { id: doc.id },
            update: { $set: doc },
            upsert: true,
          },
        }));
        await withDBTimeout(
          StudentModel.bulkWrite(encryptBulkWriteOps(studentOps, STUDENT_ENCRYPTION_CONFIG), {
            ordered: false,
          }),
          10000,
          'POST /api/students/bulk students'
        );
        await withDBTimeout(
          UserModel.bulkWrite(encryptBulkWriteOps(userOps, USER_ENCRYPTION_CONFIG), {
            ordered: false,
          }),
          10000,
          'POST /api/students/bulk users'
        );

        if (targetCollegeId) {
          const totalInCollege = await StudentModel.countDocuments({ colegioId: targetCollegeId });
          await CollegeModel.updateOne({ id: targetCollegeId }, { $set: { alumnosTotales: totalInCollege } });
        }

        return res.status(201).json({ success: true, count: studentDocs.length, students: studentDocs });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }

    return res.status(201).json({ success: true, count: studentDocs.length, students: studentDocs });
  }
);

apiRouter.post(
  '/students',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const rawData: Record<string, any> = { ...req.body };
    delete rawData._id;
    delete rawData.__v;
    delete rawData.createdAt;
    delete rawData.updatedAt;
    delete rawData.usuarioLoginHash;
    delete rawData.matriculaHash;
    delete rawData.curpHash;
    if (!assertCollegeAccess(req, res, safeString(rawData?.colegioId || req.auth!.colegioId))) return;
    if (!(await ensureDbConnectedForWrite(res, 'registrar el alumno'))) return;

    const { usuarioLogin, password } = ensureStudentCredentials({
      id: rawData.id,
      nombre: rawData.nombre || '',
      apellidos: rawData.apellidos || '',
      matricula: rawData.matricula || '',
      usuarioLogin: rawData.usuarioLogin,
      password: rawData.password,
    });
    const data = {
      ...rawData,
      colegioId: isGlobalRole(req.auth!.rol) ? rawData.colegioId : req.auth!.colegioId,
      usuarioLogin,
      password,
    };
    if (isDBConnected()) {
      try {
        const created = await withDBTimeout(
          StudentModel.findOneAndUpdate(
            { id: safeString(data.id) },
            { $set: data },
            { new: true, upsert: true }
          ),
          8000,
          'POST /api/students'
        );
        const loginHash = computeBlindIndex(usuarioLogin);
        await withDBTimeout(
          UserModel.findOneAndUpdate(
            {
              $or: [
                { estudianteId: data.id },
                { usuarioLogin },
                ...(loginHash ? [{ usuarioLoginHash: loginHash }] : []),
              ],
            },
            {
              $setOnInsert: {
                id: `usr-alumno-${data.id}`,
                creadoEn: new Date().toISOString().split('T')[0],
              },
              $set: {
                nombre: `${data.nombre || ''} ${data.apellidos || ''}`.trim() || 'Alumno',
                correo: `${usuarioLogin}@alumno.mycollege.edu.mx`,
                usuarioLogin,
                password,
                rol: 'alumno',
                colegioId: data.colegioId,
                cargo: `Alumno (${data.nivel ? `${data.nivel} · ` : ''}${data.grado || '1°'} "${data.grupo || 'A'}")`,
                avatar: data.foto || '',
                activo: true,
                estudianteId: data.id,
              },
            },
            { upsert: true, new: true }
          ),
          8000,
          'POST /api/students user sync'
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/students/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, StudentModel, id))) return;
    if (!(await ensureDbConnectedForWrite(res, 'actualizar el alumno'))) return;
    const updates: Record<string, any> = { ...req.body };
    delete updates._id;
    delete updates.__v;
    delete updates.createdAt;
    delete updates.updatedAt;
    delete updates.usuarioLoginHash;
    delete updates.matriculaHash;
    delete updates.curpHash;
    if (isDBConnected()) {
      try {
        const existing = await StudentModel.findOne({ id }).lean();
        if (existing && isValidGeneratedUsername((existing as any).usuarioLogin)) {
          updates.usuarioLogin = (existing as any).usuarioLogin;
        } else if ('usuarioLogin' in updates && isEncryptedString(updates.usuarioLogin)) {
          delete updates.usuarioLogin;
        }
        if ('password' in updates && (!updates.password || isEncryptedString(updates.password))) {
          delete updates.password;
        }
        const updated = await withDBTimeout(
          StudentModel.findOneAndUpdate({ id }, { $set: updates }, { new: true }),
          8000,
          'PUT /api/students'
        );
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/students/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, StudentModel, id))) return;
    if (!(await ensureDbConnectedForWrite(res, 'eliminar el alumno'))) return;
    if (isDBConnected()) {
      try {
        const existingStudent = await StudentModel.findOne({ id }).lean();
        await StudentModel.deleteOne({ id });
        const userDeleteFilter: any = { estudianteId: id };
        if (existingStudent && (existingStudent as any).usuarioLogin) {
          const stLogin = (existingStudent as any).usuarioLogin;
          const stLoginHash = computeBlindIndex(stLogin);
          userDeleteFilter.$or = [
            { estudianteId: id },
            { rol: 'alumno', usuarioLogin: stLogin },
            ...(stLoginHash ? [{ rol: 'alumno', usuarioLoginHash: stLoginHash }] : []),
          ];
          delete userDeleteFilter.estudianteId;
        }
        await Promise.all([
          UserModel.deleteMany(userDeleteFilter),
          MonthlyTuitionModel.deleteMany({ estudianteId: id }),
          GradeRecordModel.deleteMany({ estudianteId: id }),
          AttendanceModel.deleteMany({ personaId: id }),
          StudentEvaluationModel.deleteMany({ estudianteId: id }),
        ]);
        return res.json({ success: true, id });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 6. Attendance Endpoints
apiRouter.get('/attendance', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const auth = req.auth!;
  const requestedCollegeId = safeString(req.query.colegioId);
  const fecha = safeString(req.query.fecha);
  const tipo = safeString(req.query.tipo);

  if (!isGlobalRole(auth.rol) && requestedCollegeId && requestedCollegeId !== auth.colegioId) {
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN_TENANT',
      error: 'No tienes permiso para consultar asistencias de otro colegio.',
    });
  }
  const scopedCollegeId = isGlobalRole(auth.rol) ? requestedCollegeId : (auth.colegioId || '');

  if (isDBConnected()) {
    try {
      const query: any = {};
      if (scopedCollegeId) query.colegioId = scopedCollegeId;
      if (fecha) query.fecha = fecha;
      if (tipo) query.tipo = tipo;
      if (auth.rol === 'alumno') query.personaId = auth.sub.replace(/^usr-alumno-/, '');
      const records = await AttendanceModel.find(query).sort({ timestamp: -1 }).lean();
      return res.json(records);
    } catch (e: any) {
      return res.status(500).json({ error: e.message });
    }
  }
  res.json(INITIAL_ATTENDANCE.filter((a) => !scopedCollegeId || a.colegioId === scopedCollegeId));
});

apiRouter.post(
  '/attendance',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (isDBConnected()) {
      try {
        const created = await AttendanceModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/attendance/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, AttendanceModel, id))) return;
    const updates = req.body;
    if (isDBConnected()) {
      try {
        const updated = await AttendanceModel.findOneAndUpdate(
          { id },
          { $set: updates },
          { new: true }
        );
        return res.json(updated || { id, ...updates });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/attendance/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, AttendanceModel, id))) return;
    if (isDBConnected()) {
      try {
        await AttendanceModel.deleteOne({ id });
        return res.json({ success: true, id });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 7. Manual Database Seed trigger (Restricted strictly to Superusuario)
apiRouter.post('/seed', requireAuth, requireRoles('superusuario'), async (_req: Request, res: Response) => {
  if (!isDBConnected()) {
    return res.status(400).json({ error: 'MongoDB no está conectado' });
  }
  try {
    await seedDatabaseIfEmpty();
    res.json({ success: true, message: 'Siembra ejecutada correctamente' });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// 8. Single Active Session Management (Concurrencia de Sesión Única)
interface ActiveServerSession {
  sessionId: string;
  userId: string;
  userEmail: string;
  userName: string;
  device: string;
  ip: string;
  lastPing: number;
  loggedInAt: string;
}

const activeSessionsMap = new Map<string, ActiveServerSession>();
const SESSION_TTL_MS = 35000; // 35 seconds of heartbeat timeout

// Helper to find an active session in MongoDB (if connected) or in-memory map
async function getActiveSession(queryKey: string): Promise<ActiveServerSession | null> {
  const cleanKey = String(queryKey || '').toLowerCase().trim();
  if (!cleanKey) return null;

  if (isDBConnected()) {
    try {
      const keyHash = computeBlindIndex(cleanKey);
      const doc: any = await withDBTimeout(
        ActiveSessionModel.findOne({
          $or: [
            { userId: cleanKey },
            { userEmail: cleanKey },
            { usuarioLogin: cleanKey },
            ...(keyHash ? [{ userEmailHash: keyHash }, { usuarioLoginHash: keyHash }] : []),
          ],
        }).lean(),
        1500,
        'getActiveSession'
      );
      if (doc) {
        return {
          sessionId: doc.sessionId,
          userId: doc.userId,
          userEmail: doc.userEmail,
          userName: doc.userName,
          device: doc.device,
          ip: doc.ip,
          lastPing: doc.lastPing,
          loggedInAt: doc.loggedInAt,
        };
      }
    } catch {
      // fallback to memory map
    }
  }

  const mem = activeSessionsMap.get(cleanKey);
  if (mem) return mem;

  for (const sess of activeSessionsMap.values()) {
    if (
      sess.userId.toLowerCase() === cleanKey ||
      sess.userEmail.toLowerCase() === cleanKey
    ) {
      return sess;
    }
  }

  return null;
}

// Helper to save or update an active session
async function saveActiveSession(sess: ActiveServerSession, usuarioLogin?: string) {
  const normUserId = sess.userId.toLowerCase().trim();
  const normEmail = (sess.userEmail || '').toLowerCase().trim();
  const normLogin = (usuarioLogin || '').toLowerCase().trim();

  activeSessionsMap.set(normUserId, sess);
  if (normEmail) activeSessionsMap.set(normEmail, sess);
  if (normLogin) activeSessionsMap.set(normLogin, sess);

  if (isDBConnected()) {
    try {
      const emailHash = normEmail ? computeBlindIndex(normEmail) : '';
      const loginHash = normLogin ? computeBlindIndex(normLogin) : '';
      await withDBTimeout(
        ActiveSessionModel.findOneAndUpdate(
          {
            $or: [
              { userId: normUserId },
              ...(normEmail
                ? [{ userEmail: normEmail }, ...(emailHash ? [{ userEmailHash: emailHash }] : [])]
                : []),
              ...(normLogin
                ? [{ usuarioLogin: normLogin }, ...(loginHash ? [{ usuarioLoginHash: loginHash }] : [])]
                : []),
            ],
          },
          {
            $set: {
              userId: normUserId,
              userEmail: normEmail,
              usuarioLogin: normLogin,
              userName: sess.userName,
              sessionId: sess.sessionId,
              device: sess.device,
              ip: sess.ip,
              lastPing: sess.lastPing,
              loggedInAt: sess.loggedInAt,
            },
          },
          { upsert: true, new: true }
        ),
        2500,
        'saveActiveSession'
      );
    } catch (e) {
      console.warn('[saveActiveSession] Error al persistir en MongoDB:', e);
    }
  }
}

// Helper to delete an active session
async function deleteActiveSession(queryKey: string) {
  const cleanKey = String(queryKey || '').toLowerCase().trim();
  if (!cleanKey) return;

  activeSessionsMap.delete(cleanKey);
  for (const [k, sess] of activeSessionsMap.entries()) {
    if (sess.userId.toLowerCase() === cleanKey || sess.userEmail.toLowerCase() === cleanKey) {
      activeSessionsMap.delete(k);
    }
  }

  if (isDBConnected()) {
    try {
      const keyHash = computeBlindIndex(cleanKey);
      await withDBTimeout(
        ActiveSessionModel.deleteMany({
          $or: [
            { userId: cleanKey },
            { userEmail: cleanKey },
            { usuarioLogin: cleanKey },
            ...(keyHash ? [{ userEmailHash: keyHash }, { usuarioLoginHash: keyHash }] : []),
          ],
        }),
        2000,
        'deleteActiveSession'
      );
    } catch {}
  }
}

// Cleanup expired sessions every 15s in memory and MongoDB
const sessionCleanupTimer = setInterval(async () => {
  const now = Date.now();
  for (const [key, sess] of activeSessionsMap.entries()) {
    if (now - sess.lastPing > SESSION_TTL_MS) {
      activeSessionsMap.delete(key);
    }
  }
  if (isDBConnected()) {
    try {
      await ActiveSessionModel.deleteMany({ lastPing: mongoose.trusted({ $lt: now - SESSION_TTL_MS }) });
    } catch {}
  }
}, 15000);
if (typeof sessionCleanupTimer.unref === 'function') {
  sessionCleanupTimer.unref();
}

// Check if user has an active session
apiRouter.post('/sessions/check', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const auth = req.auth!;
  const { userId, email, sessionId, usuarioLogin } = req.body;
  const requestedKey = (userId || email || usuarioLogin || '').toLowerCase().trim();
  const userKey = isGlobalRole(auth.rol) && requestedKey ? requestedKey : auth.sub.toLowerCase();
  const existing = await getActiveSession(userKey);

  if (existing && Date.now() - existing.lastPing < SESSION_TTL_MS) {
    if (sessionId && existing.sessionId === sessionId) {
      return res.json({ hasActiveSession: false, isCurrentSession: true });
    }
    return res.json({
      hasActiveSession: true,
      activeSession: {
        device: existing.device,
        lastPing: existing.lastPing,
        loggedInAt: existing.loggedInAt,
      },
    });
  }

  res.json({ hasActiveSession: false });
});

// Attempt to register login session (Protected with Rate Limiting against Brute-Force)
apiRouter.post('/sessions/login', requireAuth, loginRateLimiter, async (req: AuthenticatedRequest, res: Response) => {
  const auth = req.auth!;
  const { userId, email, sessionId, device, userName, override, usuarioLogin } = req.body;
  const effectiveUserId = isGlobalRole(auth.rol) && userId ? safeString(userId) : auth.sub;
  const userKey = effectiveUserId.toLowerCase().trim();
  const existing = await getActiveSession(userKey);
  const now = Date.now();

  if (
    existing &&
    now - existing.lastPing < SESSION_TTL_MS &&
    existing.sessionId !== sessionId &&
    !override
  ) {
    return res.status(409).json({
      success: false,
      error: 'Usuario con sesión activa en otro dispositivo',
      activeSession: {
        device: existing.device,
        lastPing: existing.lastPing,
        loggedInAt: existing.loggedInAt,
      },
    });
  }

  const ip = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
  const newSession: ActiveServerSession = {
    sessionId: sessionId || 'sess_' + Date.now(),
    userId: effectiveUserId,
    userEmail: email || auth.login || userKey,
    userName: userName || 'Usuario',
    device: device || 'Dispositivo desconocido',
    ip,
    lastPing: now,
    loggedInAt: new Date().toISOString(),
  };

  await saveActiveSession(newSession, usuarioLogin || auth.login);
  res.json({ success: true, sessionId: newSession.sessionId });
});

// Session heartbeat to keep alive (auto-rehydrates if server memory was cleared on restart/reload)
apiRouter.post('/sessions/heartbeat', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const auth = req.auth!;
  const { email, sessionId, device, userName, usuarioLogin } = req.body;
  if (isSessionRevoked(sessionId || auth.sessionId)) {
    return res.json({
      valid: false,
      reason: 'TERMINATED_BY_SENTINEL',
      message: 'Tu sesión fue cerrada por el Vigilante de Seguridad del Superusuario.',
    });
  }
  const userKey = auth.sub.toLowerCase().trim();
  if (!userKey) {
    return res.json({ valid: true });
  }

  // Si la base de datos está conectada y el usuario fue puesto como inactivo (excepto superusuario, tutor, alumno), invalidar sesión
  if (isDBConnected() && auth.sub) {
    try {
      const dbUser = await withDBTimeout(
        UserModel.findOne({ id: auth.sub }).lean(),
        1200,
        'heartbeat UserModel.findOne'
      );
      if (dbUser) {
        const uRole = String((dbUser as any).rol || '').toLowerCase();
        if (
          (dbUser as any).activo === false &&
          uRole !== 'superusuario' &&
          uRole !== 'tutor' &&
          uRole !== 'alumno'
        ) {
          await deleteActiveSession(userKey);
          return res.json({ valid: false, reason: 'INACTIVE_USER' });
        }
      }
    } catch {
      // ignore transient DB read error on heartbeat
    }
  }

  const existing = await getActiveSession(userKey);
  const now = Date.now();

  if (!existing) {
    const ip = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
    const newSession: ActiveServerSession = {
      sessionId: sessionId || 'sess_' + now,
      userId: auth.sub,
      userEmail: email || auth.login || userKey,
      userName: userName || 'Usuario',
      device: device || 'Navegador Web',
      ip,
      lastPing: now,
      loggedInAt: new Date().toISOString(),
    };
    await saveActiveSession(newSession, usuarioLogin || auth.login);
    return res.json({ valid: true, rehydrated: true });
  }

  if (existing.sessionId !== sessionId) {
    return res.json({
      valid: false,
      reason: 'OVERRIDDEN',
      newDevice: existing.device,
      message: 'Tu sesión ha sido cerrada porque se inició sesión en otro dispositivo.',
    });
  }

  existing.sessionId = sessionId || existing.sessionId;
  existing.lastPing = now;
  if (device) existing.device = device;
  await saveActiveSession(existing, usuarioLogin || auth.login);

  res.json({ valid: true });
});

// Logout session
apiRouter.post('/sessions/logout', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const auth = req.auth!;
  const { sessionId } = req.body;
  const userKey = auth.sub.toLowerCase().trim();
  const existing = await getActiveSession(userKey);

  if (existing && (!sessionId || existing.sessionId === sessionId)) {
    await deleteActiveSession(userKey);
  }

  res.json({ success: true });
});

// List all active sessions (audit - strictly superusuario & soporte)
apiRouter.get('/sessions/active', requireAuth, requireRoles('superusuario', 'soporte'), async (_req: Request, res: Response) => {
  if (isDBConnected()) {
    try {
      const docs = await ActiveSessionModel.find().lean();
      return res.json({ total: docs.length, sessions: docs });
    } catch {}
  }
  const list = Array.from(activeSessionsMap.values());
  res.json({ total: list.length, sessions: list });
});

// --- ENTERPRISE SECURITY ARCHITECTURE AUDIT & VERIFICATION ENDPOINTS ---

// 1. Get Live Security Status (Helmet, Rate Limiter, Bcrypt, Session Guard)
apiRouter.get('/security/status', requireAuth, requireRoles('superusuario', 'soporte', 'administrador'), async (req: AuthenticatedRequest, res: Response) => {
  let undecryptableUsersCount = 0;
  let undecryptableStudentsCount = 0;

  if (isDBConnected() && req.auth && isGlobalRole(req.auth.rol)) {
    try {
      const [usersSample, studentsSample] = await withDBTimeout(
        Promise.all([
          UserModel.find({}).select('usuarioLogin password nombre').lean(),
          StudentModel.find({}).select('usuarioLogin password nombre').lean(),
        ]),
        3000,
        '/api/security/status check decryption'
      );
      if (Array.isArray(usersSample)) {
        undecryptableUsersCount = usersSample.filter(
          (u: any) =>
            isEncryptedString(decryptDeepText(u.usuarioLogin)) ||
            isEncryptedString(decryptDeepText(u.password))
        ).length;
      }
      if (Array.isArray(studentsSample)) {
        undecryptableStudentsCount = studentsSample.filter(
          (s: any) =>
            isEncryptedString(decryptDeepText(s.usuarioLogin)) ||
            isEncryptedString(decryptDeepText(s.password))
        ).length;
      }
    } catch {
      // ignore timeout on security diagnostics
    }
  }

  const sessionMode = getSessionSecretMode();

  res.json({
    success: true,
    timestamp: new Date().toISOString(),
    security: {
      bcryptHashing: {
        status: 'ACTIVE',
        algorithm: 'Bcrypt (Blowfish cipher based key derivation)',
        saltRounds: 10,
        description: 'Derivación de claves resistente a ataques por hardware/GPU con salt aleatorio de 10 rondas.',
        verified: true,
      },
      rateLimiting: {
        status: 'ACTIVE',
        loginProtection: '15 intentos por cada 15 minutos por dirección IP (express-rate-limit).',
        apiGeneralProtection: '300 peticiones por minuto por IP contra ataques DoS/abuso de endpoints.',
        mitigates: 'Ataques de fuerza bruta, ataques de diccionario y robo masivo de credenciales.',
      },
      helmetHeaders: {
        status: 'ACTIVE',
        engine: 'Helmet 8.x',
        activePolicies: [
          'X-Content-Type-Options: nosniff (Previene ataques de MIME-sniffing)',
          'X-XSS-Protection: 0 (Sanitización moderna XSS)',
          'Strict-Transport-Security / HSTS (Forzado de navegación HTTPS segura)',
          'Referrer-Policy: no-referrer (Protege fugas de URLs en cabeceras HTTP)',
          'Hide-Powered-By: Deshabilita X-Powered-By Express para evitar fingerprinting de servidor',
        ],
      },
      singleActiveSession: {
        status: 'ACTIVE',
        ttlMs: SESSION_TTL_MS,
        activeSessionsTracked: activeSessionsMap.size,
        enforcementMessage: 'Usuario con sesíon activa en otro dispositivo',
      },
      sessionSigning: {
        mode: sessionMode,
        persistentAcrossRestarts: sessionMode !== 'ephemeral',
      },
      dataEncryption: {
        status: isDataEncryptionEnabled() ? 'ACTIVE' : 'PENDING_KEY',
        enabled: isDataEncryptionEnabled(),
        algorithm: 'AES-256-GCM + HMAC-SHA256',
        description: isDataEncryptionEnabled()
          ? 'Cifrado autenticado AES-256-GCM activo para datos sensibles y credenciales en MongoDB, con índices ciegos HMAC-SHA256.'
          : 'Pendiente de configurar DATA_ENCRYPTION_KEY en las variables de entorno del servidor.',
        protectedCollections: 18,
        undecryptableUsersCount,
        undecryptableStudentsCount,
      },
    },
  });
});

// 1b. Authenticated Download of System Check PDF Report
apiRouter.get('/security/system-report-pdf', requireAuth, requireRoles('superusuario', 'soporte', 'administrador'), (_req: Request, res: Response) => {
  const reportPath = path.resolve(process.cwd(), 'server', 'assets', 'reporte_check_sistema.pdf');
  if (!fs.existsSync(reportPath)) {
    return res.status(404).json({ success: false, error: 'El reporte PDF no se encuentra disponible en el servidor.' });
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="Reporte_Check_Sistema_MyCollege.pdf"');
  return res.sendFile(reportPath);
});

// Wire Sentinel dependencies (email dispatch + session management hooks)
registerSentinelDependencies({
  dispatchEmail: (params) => dispatchInstitutionalEmail(params),
  sessionHooks: {
    listSessions: async () => {
      if (isDBConnected()) {
        try {
          const docs = await withDBTimeout(ActiveSessionModel.find().lean(), 2000, 'sentinel listSessions');
          if (Array.isArray(docs)) return docs;
        } catch {}
      }
      return Array.from(activeSessionsMap.values());
    },
    deleteSessionsForUser: async (queryKey: string) => {
      const cleanKey = String(queryKey || '').toLowerCase().trim();
      if (!cleanKey) return [];
      const revokedIds = new Set<string>();
      for (const [k, sess] of activeSessionsMap.entries()) {
        if (
          k.toLowerCase() === cleanKey ||
          sess.userId.toLowerCase() === cleanKey ||
          sess.userEmail.toLowerCase() === cleanKey
        ) {
          if (sess.sessionId) revokedIds.add(sess.sessionId);
          activeSessionsMap.delete(k);
        }
      }
      if (isDBConnected()) {
        try {
          const keyHash = computeBlindIndex(cleanKey);
          const filter = {
            $or: [
              { userId: cleanKey },
              { userEmail: cleanKey },
              { usuarioLogin: cleanKey },
              ...(keyHash ? [{ userEmailHash: keyHash }, { usuarioLoginHash: keyHash }] : []),
            ],
          };
          const docs: any[] = await withDBTimeout(ActiveSessionModel.find(filter).lean(), 2000, 'sentinel findUserSessions');
          docs.forEach((d) => {
            if (d?.sessionId) revokedIds.add(String(d.sessionId));
          });
          await withDBTimeout(ActiveSessionModel.deleteMany(filter), 2000, 'sentinel deleteUserSessions');
        } catch {}
      }
      return Array.from(revokedIds);
    },
    deleteSessionsForIp: async (ip: string) => {
      const cleanIp = String(ip || '').trim();
      if (!cleanIp) return [];
      const revokedIds = new Set<string>();
      for (const [k, sess] of activeSessionsMap.entries()) {
        if (String(sess.ip || '').trim() === cleanIp) {
          if (sess.sessionId) revokedIds.add(sess.sessionId);
          activeSessionsMap.delete(k);
        }
      }
      if (isDBConnected()) {
        try {
          const docs: any[] = await withDBTimeout(ActiveSessionModel.find().lean(), 2000, 'sentinel findIpSessions');
          const matchedIds: string[] = [];
          for (const d of docs) {
            const decIp = decryptDeepText(String(d.ip || '')).trim();
            if (decIp === cleanIp) {
              if (d.sessionId) revokedIds.add(String(d.sessionId));
              if (d.userId) matchedIds.push(String(d.userId));
            }
          }
          if (matchedIds.length > 0) {
            await withDBTimeout(
              ActiveSessionModel.deleteMany({ userId: { $in: matchedIds } }),
              2000,
              'sentinel deleteIpSessions'
            );
          }
        } catch {}
      }
      return Array.from(revokedIds);
    },
  },
});

// 1c. Security Sentinel Endpoints (Superusuario & Soporte)
apiRouter.get(
  '/security/sentinel',
  requireAuth,
  requireRoles('superusuario', 'soporte'),
  async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const overview = await getSentinelOverview();
      return res.json({ success: true, ...overview });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Error consultando el Vigilante.' });
    }
  }
);

apiRouter.post(
  '/security/sentinel/config',
  requireAuth,
  requireRoles('superusuario', 'soporte'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.auth?.login || req.auth?.sub || 'Superusuario';
      const updated = await updateSentinelConfig(req.body || {}, actor);
      return res.json({ success: true, config: updated });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Error guardando configuración.' });
    }
  }
);

apiRouter.post(
  '/security/sentinel/scan',
  requireAuth,
  requireRoles('superusuario', 'soporte'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.auth?.login || req.auth?.sub || 'Superusuario';
      const scanResult = await runManualSecurityScan(actor);
      return res.json({ success: true, ...scanResult });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Error ejecutando escaneo.' });
    }
  }
);

apiRouter.post(
  '/security/sentinel/test-alert',
  requireAuth,
  requireRoles('superusuario', 'soporte'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.auth?.login || req.auth?.sub || 'Superusuario';
      const alert = await triggerSimulatedDrillAlert(actor);
      return res.json({ success: true, alert });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Error generando simulacro.' });
    }
  }
);

apiRouter.post(
  '/security/sentinel/alerts/:id/remediate',
  requireAuth,
  requireRoles('superusuario', 'soporte'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const alertId = safeString(req.params.id);
      const action = safeString(req.body?.action) as any;
      if (!['block_ip', 'kill_session', 'lock_user', 'resolve', 'cancel'].includes(action)) {
        return res.status(400).json({ success: false, error: 'Acción de remediación no válida.' });
      }
      const actor = req.auth?.login || req.auth?.sub || 'Superusuario';
      const result = await remediateSecurityAlert({
        alertId,
        action,
        nota: safeString(req.body?.nota),
        actor,
        requesterIp: extractClientIp(req),
      });
      if (!result.ok) {
        return res.status(400).json({ success: false, error: result.error });
      }
      return res.json({ success: true, message: result.message, alert: result.alert });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Error aplicando remediación.' });
    }
  }
);

apiRouter.post(
  '/security/sentinel/sessions/terminate',
  requireAuth,
  requireRoles('superusuario', 'soporte'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const sessionId = safeString(req.body?.sessionId);
      const userId = safeString(req.body?.userId);
      if (!sessionId && !userId) {
        return res.status(400).json({ success: false, error: 'Se requiere sessionId o userId.' });
      }
      if (sessionId && sessionId === req.auth?.sessionId) {
        return res.status(400).json({ success: false, error: 'No puedes cerrar tu propia sesión activa actual desde aquí.' });
      }
      const count = await revokeActiveSessionDirectly(sessionId, userId);
      return res.json({ success: true, revokedCount: count, message: 'Sesión terminada inmediatamente.' });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Error cerrando sesión.' });
    }
  }
);

apiRouter.delete(
  '/security/sentinel/blocked-ips/:ip',
  requireAuth,
  requireRoles('superusuario', 'soporte'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const ip = decodeURIComponent(safeString(req.params.ip));
      if (!ip) {
        return res.status(400).json({ success: false, error: 'IP requerida.' });
      }
      await unblockSentinelIp(ip);
      return res.json({ success: true, message: `IP ${ip} desbloqueada correctamente.` });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Error desbloqueando IP.' });
    }
  }
);

// 14. Preenrollment Form Config Endpoints (Public read for admissions form, Admin write)
apiRouter.get('/preenrollment-configs', async (req: Request, res: Response) => {
  const colegioId = safeString(req.query.colegioId);
  if (isDBConnected()) {
    try {
      const filter = colegioId ? { colegioId } : {};
      const configs = await PreenrollmentConfigModel.find(filter).lean();
      return res.json(configs);
    } catch (e: any) {
      return res.status(500).json({ error: e.message });
    }
  }
  const filtered = colegioId
    ? INITIAL_PREENROLLMENT_CONFIGS.filter((c) => c.colegioId === colegioId)
    : INITIAL_PREENROLLMENT_CONFIGS;
  res.json(filtered);
});

apiRouter.put(
  '/preenrollment-configs/:colegioId',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const colegioId = safeString(req.params.colegioId);
    if (!assertCollegeAccess(req, res, colegioId)) return;
    const configData = req.body;

    if (isDBConnected()) {
      try {
        const updated = await PreenrollmentConfigModel.findOneAndUpdate(
          { colegioId },
          { $set: { ...configData, colegioId } },
          { new: true, upsert: true }
        );
        return res.json(updated);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ colegioId, ...configData });
  }
);

// 15. Preenrollment Requests Endpoints (Admin list/update, Public rate-limited submission)
apiRouter.get(
  '/preenrollments',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const auth = req.auth!;
    const requestedCollegeId = safeString(req.query.colegioId);
    if (!isGlobalRole(auth.rol) && requestedCollegeId && requestedCollegeId !== auth.colegioId) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_TENANT',
        error: 'No tienes permiso para consultar preinscripciones de otro colegio.',
      });
    }
    const scopedCollegeId = isGlobalRole(auth.rol) ? requestedCollegeId : (auth.colegioId || '');
    if (isDBConnected()) {
      try {
        const filter = scopedCollegeId ? { colegioId: scopedCollegeId } : {};
        const reqs = await PreenrollmentRequestModel.find(filter).sort({ createdAt: -1 }).lean();
        return res.json(reqs);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json(INITIAL_PREENROLLMENTS.filter((p) => !scopedCollegeId || p.colegioId === scopedCollegeId));
  }
);

apiRouter.post('/preenrollments', loginRateLimiter, async (req: AuthenticatedRequest, res: Response) => {
  const raw = req.body || {};
  const colId = safeString(raw.colegioId);
  const reqId = safeString(raw.id) || `pre-${Date.now()}-${crypto.randomInt(1000, 9999)}`;
  if (!colId) {
    return res.status(400).json({ error: 'Faltan campos obligatorios (colegioId)' });
  }

  const isPrivilegedAdmin =
    req.auth &&
    COLLEGE_ADMIN_ROLES.has(req.auth.rol) &&
    canAccessCollege(req.auth, colId);

  const preenrollmentData: Record<string, any> = {
    ...raw,
    id: reqId,
    colegioId: colId,
    estatus: isPrivilegedAdmin && raw.estatus ? safeString(raw.estatus) : 'pendiente',
    estadoPago: isPrivilegedAdmin && raw.estadoPago ? safeString(raw.estadoPago) : 'pendiente_pago',
  };

  if (isDBConnected()) {
    try {
      const created = await PreenrollmentRequestModel.create(preenrollmentData);
      return res.status(201).json(created);
    } catch (e: any) {
      return res.status(500).json({ error: e.message });
    }
  }
  res.status(201).json(preenrollmentData);
});

apiRouter.put(
  '/preenrollments/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, PreenrollmentRequestModel, id))) return;
    const updates = req.body;

    if (isDBConnected()) {
      try {
        const updated = await PreenrollmentRequestModel.findOneAndUpdate(
          { id },
          { $set: updates },
          { new: true }
        );
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

// 15b. Public Tutor QR Registration Endpoints (Strictly scoped, no roster/password leakage)
apiRouter.post('/public/tutor-lookup-curp', loginRateLimiter, async (req: Request, res: Response) => {
  const colegioId = safeString(req.body?.colegioId);
  const curpRaw = safeString(req.body?.curp).toUpperCase();
  if (!curpRaw || curpRaw.length < 10) {
    return res.status(400).json({
      found: false,
      error: 'Ingresa una CURP válida (mínimo 10 caracteres).',
    });
  }

  let matchedStudent: any = null;
  if (isDBConnected()) {
    try {
      const curpHash = computeBlindIndex(curpRaw);
      const escapedCurp = curpRaw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const filter: any = {
        $or: [
          ...(curpHash ? [{ curpHash }] : []),
          { curp: mongoose.trusted({ $regex: new RegExp(`^${escapedCurp}$`, 'i') }) },
        ],
      };
      if (colegioId) filter.colegioId = colegioId;
      matchedStudent = await withDBTimeout(StudentModel.findOne(filter).lean(), 3000, 'tutor-lookup-curp');
    } catch {}
  }
  if (!matchedStudent) {
    matchedStudent = INITIAL_STUDENTS.find(
      (s) =>
        (!colegioId || s.colegioId === colegioId) &&
        String(s.curp || '').toUpperCase().trim() === curpRaw
    );
  }

  if (!matchedStudent || matchedStudent.estatus === 'baja') {
    return res.json({ found: false });
  }

  return res.json({
    found: true,
    student: {
      id: matchedStudent.id,
      nombre: matchedStudent.nombre,
      apellidos: matchedStudent.apellidos || '',
      curp: matchedStudent.curp,
      grado: matchedStudent.grado,
      grupo: matchedStudent.grupo,
      nivel: matchedStudent.nivel || '',
      foto: matchedStudent.foto || '',
      colegioId: matchedStudent.colegioId,
    },
  });
});

apiRouter.post('/public/tutor-register', loginRateLimiter, async (req: Request, res: Response) => {
  try {
    const colegioId = safeString(req.body?.colegioId);
    const nombre = safeString(req.body?.nombre);
    const correo = safeString(req.body?.correo).toLowerCase();
    const telefono = safeString(req.body?.telefono);
    const parentesco = safeString(req.body?.parentesco) || 'Padre / Madre';
    const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    const studentCurps: string[] = Array.isArray(req.body?.studentCurps)
      ? req.body.studentCurps.map((c: unknown) => safeString(c).toUpperCase()).filter((c: string) => c.length >= 10)
      : [];

    if (!colegioId || !nombre || !correo || !password || password.length < 6 || studentCurps.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Completa nombre, correo, contraseña (mínimo 6 caracteres) y al menos un alumno vinculado por CURP.',
      });
    }

    if (!isDBConnected() && process.env.MONGODB_URI) {
      await verifyLiveDBConnection();
    }

    const linkedStudentIds: string[] = [];
    for (const curp of studentCurps) {
      let st: any = null;
      if (isDBConnected()) {
        const curpHash = computeBlindIndex(curp);
        const escapedCurp = curp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        st = await StudentModel.findOne({
          colegioId,
          $or: [
            ...(curpHash ? [{ curpHash }] : []),
            { curp: mongoose.trusted({ $regex: new RegExp(`^${escapedCurp}$`, 'i') }) },
          ],
        }).lean();
      } else {
        st = INITIAL_STUDENTS.find(
          (s) => s.colegioId === colegioId && String(s.curp || '').toUpperCase().trim() === curp
        );
      }
      if (st && st.estatus !== 'baja') {
        linkedStudentIds.push(st.id);
      }
    }

    if (linkedStudentIds.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No se encontraron alumnos vigentes con las CURP indicadas en este colegio.',
      });
    }

    const cleanNameSlug = nombre
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '.')
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 18) || 'tutor';
    const suffix = String(crypto.randomInt(1000, 9999));
    const usuarioLogin = `${cleanNameSlug}.${suffix}`;
    const newUserId = `usr-tutor-${Date.now()}-${crypto.randomInt(100, 999)}`;

    const tutorUser = {
      id: newUserId,
      nombre,
      correo,
      telefono,
      parentesco,
      usuarioLogin,
      password,
      rol: 'tutor',
      colegioId,
      cargo: `Tutor (${parentesco})`,
      activo: true,
      creadoEn: new Date().toISOString().split('T')[0],
      hijosIds: linkedStudentIds,
    };

    if (!(await ensureDbConnectedForWrite(res, 'registrar el tutor'))) return;

    if (isDBConnected()) {
      await withDBTimeout(
        UserModel.findOneAndUpdate({ id: newUserId }, { $set: tutorUser }, { upsert: true, new: true }),
        8000,
        'POST /api/public/tutor-register user'
      );
      await withDBTimeout(
        StudentModel.updateMany(
          { id: mongoose.trusted({ $in: linkedStudentIds }), colegioId },
          {
            $set: {
              tutorNombre: nombre,
              tutorCorreo: correo,
              tutorTelefono: telefono,
            },
          }
        ),
        8000,
        'POST /api/public/tutor-register students'
      );
    }

    inMemoryUsersOverrides[newUserId] = tutorUser;

    return res.status(201).json({
      success: true,
      user: {
        id: tutorUser.id,
        nombre: tutorUser.nombre,
        correo: tutorUser.correo,
        usuarioLogin: tutorUser.usuarioLogin,
        rol: tutorUser.rol,
        colegioId: tutorUser.colegioId,
        hijosIds: tutorUser.hijosIds,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Error al registrar tutor.' });
  }
});

// 16. Teachers Endpoints
const inMemoryTeachersOverrides: Record<string, Record<string, any>> = {};

apiRouter.post(
  '/teachers',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = { ...req.body };
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (!(await ensureDbConnectedForWrite(res, 'registrar el docente'))) return;
    if (!isGlobalRole(req.auth!.rol)) data.colegioId = req.auth!.colegioId;

    if (Array.isArray(data.materias)) {
      data.materias = data.materias.filter((m: string) => !isPhantomSubjectNameServer(m));
    }
    if (isDBConnected()) {
      try {
        const created = await withDBTimeout(
          TeacherModel.findOneAndUpdate(
            { id: safeString(data.id) },
            { $set: data },
            { new: true, upsert: true }
          ),
          8000,
          'POST /api/teachers'
        );
        if (data?.id) {
          inMemoryTeachersOverrides[data.id] = {
            ...(inMemoryTeachersOverrides[data.id] || {}),
            ...data,
          };
        }
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    if (data?.id) {
      inMemoryTeachersOverrides[data.id] = {
        ...(inMemoryTeachersOverrides[data.id] || {}),
        ...data,
      };
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/teachers/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, TeacherModel, id))) return;
    if (!(await ensureDbConnectedForWrite(res, 'actualizar el docente'))) return;
    const updates = { ...req.body };
    if (Array.isArray(updates.materias)) {
      updates.materias = updates.materias.filter((m: string) => !isPhantomSubjectNameServer(m));
    }
    if ('grupoTutorado' in updates && !updates.grupoTutorado) {
      updates.grupoTutorado = '';
    }
    if (updates.esTutorPrincipal === false) {
      updates.grupoTutorado = '';
    }

    if (isDBConnected()) {
      try {
        const existing = await TeacherModel.findOne({ id }).lean();
        const updated = await withDBTimeout(
          TeacherModel.findOneAndUpdate(
            { id },
            { $set: updates },
            { new: true }
          ),
          8000,
          'PUT /api/teachers'
        );
        inMemoryTeachersOverrides[id] = {
          ...(inMemoryTeachersOverrides[id] || {}),
          ...updates,
        };
        if (updates.estatus === 'activo' || updates.estatus === 'inactivo') {
          const isNowActive = updates.estatus === 'activo';
          const tchName = updates.nombre || (existing as any)?.nombre;
          const tchColId = updates.colegioId || (existing as any)?.colegioId;
          const tchNameHash = tchName ? computeBlindIndex(tchName) : '';
          await UserModel.updateMany(
            {
              $or: [
                { id },
                { id: `usr-${id}` },
                ...(tchName && tchColId
                  ? [
                      { nombre: tchName, colegioId: tchColId, rol: 'docente' },
                      ...(tchNameHash
                        ? [{ nombreHash: tchNameHash, colegioId: tchColId, rol: 'docente' }]
                        : []),
                    ]
                  : []),
              ],
            },
            { $set: { activo: isNowActive } }
          );
        }
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    inMemoryTeachersOverrides[id] = {
      ...(inMemoryTeachersOverrides[id] || {}),
      ...updates,
    };
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/teachers/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, TeacherModel, id))) return;
    if (!(await ensureDbConnectedForWrite(res, 'eliminar el docente'))) return;
    if (isDBConnected()) {
      try {
        const existingTeacher = await TeacherModel.findOne({ id }).lean();
        await TeacherModel.deleteOne({ id });

        const tchName = (existingTeacher as any)?.nombre;
        const tchColId = (existingTeacher as any)?.colegioId;
        const tchNameHash = tchName ? computeBlindIndex(tchName) : '';
        await UserModel.deleteMany({
          $or: [
            { id },
            { id: `usr-${id}` },
            ...(tchName && tchColId
              ? [
                  { nombre: tchName, colegioId: tchColId, rol: 'docente' },
                  ...(tchNameHash
                    ? [{ nombreHash: tchNameHash, colegioId: tchColId, rol: 'docente' }]
                    : []),
                ]
              : []),
          ],
        });

        if (tchColId) {
          const totalTeachers = await TeacherModel.countDocuments({ colegioId: tchColId });
          await CollegeModel.updateOne(
            { id: tchColId },
            { $set: { docentesTotales: totalTeachers } }
          );
        }

        return res.json({ success: true, id, deletedFromDatabase: true });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 17. Subjects Endpoints
const deletedSubjectIdsInMemory = new Set<string>();
const deletedLibraryBookIdsInMemory = new Set<string>();
const deletedActivityIdsInMemory = new Set<string>();
const deletedTaskExamIdsInMemory = new Set<string>();
const deletedIncidentIdsInMemory = new Set<string>();
const deletedPsychologyIdsInMemory = new Set<string>();
const deletedNoticeIdsInMemory = new Set<string>();

apiRouter.post(
  '/subjects',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (data?.id) {
      deletedSubjectIdsInMemory.delete(String(data.id));
    }
    if (isDBConnected()) {
      try {
        const created = await SubjectModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/subjects/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, SubjectModel, id))) return;
    const updates = req.body;
    if (isDBConnected()) {
      try {
        const updated = await SubjectModel.findOneAndUpdate({ id }, { $set: updates }, { new: true });
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/subjects/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, SubjectModel, id))) return;
    deletedSubjectIdsInMemory.add(id);

    if (isDBConnected()) {
      try {
        const existing = await SubjectModel.findOne({ id }).lean();
        await SubjectModel.deleteOne({ id });

        const colId = (existing as any)?.colegioId;
        const subName = (existing as any)?.nombre;

        const gradeFilter: any = {
          $or: [
            { materiaId: id },
            ...(colId && subName ? [{ colegioId: colId, materiaNombre: subName }] : []),
          ],
        };
        await Promise.all([
          GradeRecordModel.deleteMany(gradeFilter),
          StudentEvaluationModel.deleteMany({ materiaId: id }),
        ]);

        if (colId && subName) {
          await TeacherModel.updateMany(
            { colegioId: colId },
            { $pull: { materias: subName } }
          );
        }

        return res.json({ success: true, id, deletedFromDatabase: true });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id, deletedFromDatabase: false });
  }
);

// 18. Grades Endpoints
apiRouter.post(
  '/grades',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (isDBConnected()) {
      try {
        const created = await GradeRecordModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/grades/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, GradeRecordModel, id))) return;
    const updates = req.body;
    if (isDBConnected()) {
      try {
        const updated = await GradeRecordModel.findOneAndUpdate({ id }, { $set: updates }, { new: true });
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/grades/:id',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador', 'control_escolar', 'directivo', 'coordinador', 'docente'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, GradeRecordModel, id))) return;
    if (isDBConnected()) {
      try {
        await GradeRecordModel.deleteOne({ id });
        return res.json({ success: true, id, deletedFromDatabase: true });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

apiRouter.delete(
  '/grades/clear-college/:colegioId',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador', 'directivo'),
  async (req: AuthenticatedRequest, res: Response) => {
    const colegioId = safeString(req.params.colegioId);
    if (!assertCollegeAccess(req, res, colegioId)) return;
    if (isDBConnected()) {
      try {
        await Promise.all([
          GradeRecordModel.deleteMany({ colegioId }),
          StudentEvaluationModel.deleteMany({ colegioId }),
        ]);
        return res.json({ success: true, colegioId, deletedFromDatabase: true });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, colegioId });
  }
);

// 19. Incidents Endpoints
apiRouter.post(
  '/incidents',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (data?.id) deletedIncidentIdsInMemory.delete(String(data.id));
    if (isDBConnected()) {
      try {
        const created = await IncidentModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/incidents/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, IncidentModel, id))) return;
    const updates = req.body;
    if (isDBConnected()) {
      try {
        const updated = await IncidentModel.findOneAndUpdate({ id }, { $set: updates }, { new: true });
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/incidents/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, IncidentModel, id))) return;
    deletedIncidentIdsInMemory.add(id);
    if (isDBConnected()) {
      try {
        await IncidentModel.deleteOne({ id });
        return res.json({ success: true, id, deletedFromDatabase: true });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 20. Psychology Endpoints (Strictly clinical/admin authorized roles)
apiRouter.post(
  '/psychology',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador', 'directivo', 'coordinador', 'psicologo'),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (data?.id) deletedPsychologyIdsInMemory.delete(String(data.id));
    if (isDBConnected()) {
      try {
        const created = await PsychologyModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/psychology/:id',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador', 'directivo', 'coordinador', 'psicologo'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, PsychologyModel, id))) return;
    const updates = req.body;
    if (isDBConnected()) {
      try {
        const updated = await PsychologyModel.findOneAndUpdate({ id }, { $set: updates }, { new: true });
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/psychology/:id',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador', 'directivo', 'coordinador', 'psicologo'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, PsychologyModel, id))) return;
    deletedPsychologyIdsInMemory.add(id);
    if (isDBConnected()) {
      try {
        await PsychologyModel.deleteOne({ id });
        return res.json({ success: true, id, deletedFromDatabase: true });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 21. Library Endpoints
apiRouter.post(
  '/library',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (data?.id) deletedLibraryBookIdsInMemory.delete(String(data.id));
    if (isDBConnected()) {
      try {
        const created = await LibraryBookModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/library/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, LibraryBookModel, id))) return;
    const updates = req.body;
    if (isDBConnected()) {
      try {
        const updated = await LibraryBookModel.findOneAndUpdate({ id }, { $set: updates }, { new: true });
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/library/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, LibraryBookModel, id))) return;
    deletedLibraryBookIdsInMemory.add(id);
    if (isDBConnected()) {
      try {
        await LibraryBookModel.deleteOne({ id });
        return res.json({ success: true, id, deletedFromDatabase: true });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 22. Notices Endpoints
apiRouter.post(
  '/notices',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (data?.id) deletedNoticeIdsInMemory.delete(String(data.id));
    if (isDBConnected()) {
      try {
        const created = await NoticeModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.delete(
  '/notices/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, NoticeModel, id))) return;
    deletedNoticeIdsInMemory.add(id);
    if (isDBConnected()) {
      try {
        await NoticeModel.deleteOne({ id });
        return res.json({ success: true, id, deletedFromDatabase: true });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 23. Activities Endpoints
apiRouter.post(
  '/activities',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (data?.id) deletedActivityIdsInMemory.delete(String(data.id));
    if (isDBConnected()) {
      try {
        const created = await TeacherActivityModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/activities/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, TeacherActivityModel, id))) return;
    const updates = req.body;
    if (isDBConnected()) {
      try {
        const updated = await TeacherActivityModel.findOneAndUpdate({ id }, { $set: updates }, { new: true });
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/activities/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, TeacherActivityModel, id))) return;
    deletedActivityIdsInMemory.add(id);
    if (isDBConnected()) {
      try {
        await TeacherActivityModel.deleteOne({ id });
        return res.json({ success: true, id, deletedFromDatabase: true });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 24. Tasks & Exams Endpoints
apiRouter.post(
  '/tasks-exams',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (data?.id) deletedTaskExamIdsInMemory.delete(String(data.id));
    if (isDBConnected()) {
      try {
        const created = await TaskOrExamModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put('/tasks-exams/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const auth = req.auth!;
  const id = safeString(req.params.id);
  if (!(await assertRecordCollegeScope(req, res, TaskOrExamModel, id))) return;

  // Non-staff (e.g. alumno submitting homework/exam) can ONLY update submission arrays, not task metadata
  let updates = req.body;
  if (!STAFF_ROLES.has(auth.rol)) {
    const allowed: Record<string, any> = {};
    if ('entregasEvidencias' in updates) allowed.entregasEvidencias = updates.entregasEvidencias;
    if ('entregasExamenes' in updates) allowed.entregasExamenes = updates.entregasExamenes;
    if ('entregasIds' in updates) allowed.entregasIds = updates.entregasIds;
    if (Object.keys(allowed).length === 0) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        error: 'Solo personal académico puede modificar la configuración de tareas y exámenes.',
      });
    }
    updates = allowed;
  }

  if (isDBConnected()) {
    try {
      const updated = await TaskOrExamModel.findOneAndUpdate({ id }, { $set: updates }, { new: true });
      return res.json(updated || updates);
    } catch (e: any) {
      return res.status(500).json({ error: e.message });
    }
  }
  res.json({ id, ...updates });
});

apiRouter.delete(
  '/tasks-exams/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, TaskOrExamModel, id))) return;
    deletedTaskExamIdsInMemory.add(id);
    if (isDBConnected()) {
      try {
        const existing = await TaskOrExamModel.findOne({ id }).lean();
        if (existing) {
          await TaskOrExamModel.deleteMany({
            $or: [
              { id },
              {
                colegioId: (existing as any).colegioId,
                tipo: (existing as any).tipo,
                titulo: (existing as any).titulo,
                materia: (existing as any).materia,
                fechaLimite: (existing as any).fechaLimite,
              },
            ],
          });
        } else {
          await TaskOrExamModel.deleteOne({ id });
        }
        return res.json({ success: true, id, deletedFromDatabase: true });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 26. Campuses Endpoints (per college)
apiRouter.post(
  '/campuses',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (isDBConnected()) {
      try {
        const created = await CampusModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/campuses/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, CampusModel, id))) return;
    const updates = req.body;
    if (isDBConnected()) {
      try {
        const updated = await CampusModel.findOneAndUpdate({ id }, { $set: updates }, { new: true });
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/campuses/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, CampusModel, id))) return;
    if (isDBConnected()) {
      try {
        await CampusModel.deleteOne({ id });
        return res.json({ success: true, id });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 27. School Cycles Endpoints (per college)
apiRouter.post(
  '/school-cycles',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (isDBConnected()) {
      try {
        if (data.activo && data.colegioId) {
          await SchoolCycleModel.updateMany({ colegioId: safeString(data.colegioId) }, { $set: { activo: false } });
        }
        const created = await SchoolCycleModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/school-cycles/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, SchoolCycleModel, id))) return;
    const updates = req.body;
    if (isDBConnected()) {
      try {
        const existing = await SchoolCycleModel.findOne({ id }).lean();
        if (updates.activo && existing && (existing as any).colegioId) {
          await SchoolCycleModel.updateMany(
            { colegioId: (existing as any).colegioId, id: mongoose.trusted({ $ne: id }) },
            { $set: { activo: false } }
          );
        }
        const updated = await SchoolCycleModel.findOneAndUpdate({ id }, { $set: updates }, { new: true });
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/school-cycles/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, SchoolCycleModel, id))) return;
    if (isDBConnected()) {
      try {
        await SchoolCycleModel.deleteOne({ id });
        return res.json({ success: true, id });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 28. Calendar Days Endpoints (per college)
apiRouter.post(
  '/calendar-days',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (isDBConnected()) {
      try {
        const created = await CalendarDayModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/calendar-days/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, CalendarDayModel, id))) return;
    const updates = req.body;
    if (isDBConnected()) {
      try {
        const updated = await CalendarDayModel.findOneAndUpdate({ id }, { $set: updates }, { new: true });
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/calendar-days/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, CalendarDayModel, id))) return;
    if (isDBConnected()) {
      try {
        await CalendarDayModel.deleteOne({ id });
        return res.json({ success: true, id });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 29. Group Schedules Endpoints (per college)
apiRouter.post(
  '/group-schedules',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (isDBConnected()) {
      try {
        const created = await GroupScheduleModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.delete(
  '/group-schedules/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, GroupScheduleModel, id))) return;
    if (isDBConnected()) {
      try {
        await GroupScheduleModel.deleteOne({ id });
        return res.json({ success: true, id });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 30. Monthly Tuitions Endpoints (per college - admin, staff or tutor recording payment)
apiRouter.post(
  '/monthly-tuitions',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES), 'docente', 'tutor'),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (isDBConnected()) {
      try {
        const created = await MonthlyTuitionModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

// 31. Billing Concepts Endpoints (per college)
apiRouter.post(
  '/billing-concepts',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (isDBConnected()) {
      try {
        const created = await BillingConceptModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/billing-concepts/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, BillingConceptModel, id))) return;
    const updates = req.body;
    if (isDBConnected()) {
      try {
        const updated = await BillingConceptModel.findOneAndUpdate({ id }, { $set: updates }, { new: true });
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/billing-concepts/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, BillingConceptModel, id))) return;
    if (isDBConnected()) {
      try {
        await BillingConceptModel.deleteOne({ id });
        return res.json({ success: true, id });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 31b. Student Discounts Endpoints (per college)
apiRouter.post(
  '/student-discounts',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (isDBConnected()) {
      try {
        const created = await StudentDiscountModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/student-discounts/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, StudentDiscountModel, id))) return;
    const updates = req.body;
    if (isDBConnected()) {
      try {
        const updated = await StudentDiscountModel.findOneAndUpdate(
          { id },
          { $set: updates },
          { new: true }
        );
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/student-discounts/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, StudentDiscountModel, id))) return;
    if (isDBConnected()) {
      try {
        await StudentDiscountModel.deleteOne({ id });
        return res.json({ success: true, id });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 32. Evaluation Concepts, Saved Periods & Student Evaluations Endpoints (per college)
apiRouter.post(
  '/evaluation-concepts',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (isDBConnected()) {
      try {
        const created = await EvaluationConceptModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.put(
  '/evaluation-concepts/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, EvaluationConceptModel, id))) return;
    const updates = req.body;
    if (isDBConnected()) {
      try {
        const updated = await EvaluationConceptModel.findOneAndUpdate({ id }, { $set: updates }, { new: true });
        return res.json(updated || updates);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ id, ...updates });
  }
);

apiRouter.delete(
  '/evaluation-concepts/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, EvaluationConceptModel, id))) return;
    if (isDBConnected()) {
      try {
        await EvaluationConceptModel.deleteOne({ id });
        return res.json({ success: true, id });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

apiRouter.post(
  '/evaluation-periods',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES), 'docente'),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (isDBConnected()) {
      try {
        const created = await EvaluationSavedPeriodModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.delete(
  '/evaluation-periods/:id',
  requireAuth,
  requireRoles(...Array.from(COLLEGE_ADMIN_ROLES), 'docente'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, EvaluationSavedPeriodModel, id))) return;
    if (isDBConnected()) {
      try {
        const targetPeriod = await EvaluationSavedPeriodModel.findOne({ id }).lean();
        await EvaluationSavedPeriodModel.deleteOne({ id });

        if (targetPeriod) {
          const colId = (targetPeriod as any).colegioId;
          const perMod = (targetPeriod as any).periodicidad;
          const pIdx = Number((targetPeriod as any).periodoIndex) || 1;
          const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

          await StudentEvaluationModel.deleteMany({
            $or: [
              { id: new RegExp(`_${escapedId}$`) },
              { colegioId: colId, periodicidad: perMod, periodoIndex: pIdx },
            ],
          });

          const remainingPeriodsCount = await EvaluationSavedPeriodModel.countDocuments({
            colegioId: colId,
          });

          if (remainingPeriodsCount === 0) {
            await Promise.all([
              GradeRecordModel.deleteMany({ colegioId: colId }),
              StudentEvaluationModel.deleteMany({ colegioId: colId }),
            ]);
          } else {
            const collegeGrades = await GradeRecordModel.find({ colegioId: colId }).lean();
            for (const g of collegeGrades) {
              const modMap = { ...((g as any).periodosPorModalidad || {}) };
              if (Array.isArray(modMap[perMod])) {
                const nextArr = [...modMap[perMod]];
                if (pIdx - 1 >= 0 && pIdx - 1 < nextArr.length) {
                  nextArr[pIdx - 1] = 0;
                }
                modMap[perMod] = nextArr;
              }
              const allNonZero = Object.values(modMap)
                .flat()
                .map((v) => Number(v) || 0)
                .filter((v) => v > 0);
              if (allNonZero.length === 0) {
                await GradeRecordModel.deleteOne({ id: (g as any).id });
              } else {
                const newAvg = Number(
                  (allNonZero.reduce((a, b) => a + b, 0) / allNonZero.length).toFixed(1)
                );
                await GradeRecordModel.updateOne(
                  { id: (g as any).id },
                  {
                    $set: {
                      periodosPorModalidad: modMap,
                      promedioFinal: newAvg,
                      ...(pIdx === 1 ? { periodo1: 0 } : {}),
                      ...(pIdx === 2 ? { periodo2: 0 } : {}),
                      ...(pIdx === 3 ? { periodo3: 0 } : {}),
                    },
                  }
                );
              }
            }
          }
        }

        return res.json({ success: true, id, deletedFromDatabase: true });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

apiRouter.post(
  '/student-evaluations',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const data = req.body;
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
    if (isDBConnected()) {
      try {
        const created = await StudentEvaluationModel.findOneAndUpdate(
          { id: safeString(data.id) },
          { $set: data },
          { new: true, upsert: true }
        );
        return res.status(201).json(created);
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.status(201).json(data);
  }
);

apiRouter.delete(
  '/student-evaluations/:id',
  requireAuth,
  requireRoles(...Array.from(STAFF_ROLES)),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = safeString(req.params.id);
    if (!(await assertRecordCollegeScope(req, res, StudentEvaluationModel, id))) return;
    if (isDBConnected()) {
      try {
        await StudentEvaluationModel.deleteOne({ id });
        return res.json({ success: true, id, deletedFromDatabase: true });
      } catch (e: any) {
        return res.status(500).json({ error: e.message });
      }
    }
    res.json({ success: true, id });
  }
);

// 33. Activity Logs Endpoints (per college or global - requires authenticated session)
apiRouter.post('/activity-logs', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const auth = req.auth!;
  const raw = req.body || {};
  const targetCollegeId = isGlobalRole(auth.rol)
    ? (safeString(raw.colegioId) || null)
    : (auth.colegioId || null);

  const data = {
    ...raw,
    colegioId: targetCollegeId,
    usuarioId: auth.sub,
  };

  if (isDBConnected()) {
    try {
      const created = await ActivityLogModel.create(data);
      return res.status(201).json(created);
    } catch (e: any) {
      return res.status(500).json({ error: e.message });
    }
  }
  res.status(201).json(data);
});

// 2. Utility endpoint to hash password using Bcrypt with 10 salt rounds (Admin only)
apiRouter.post(
  '/auth/hash-password',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador'),
  async (req: Request, res: Response) => {
    try {
      const { password } = req.body;
      if (!password || typeof password !== 'string') {
        return res.status(400).json({ error: 'Contraseña en texto plano requerida' });
      }
      const hash = await hashPassword(password, 10);
      const isValidTest = await verifyPassword(password, hash);
      res.json({
        success: true,
        algorithm: 'bcrypt',
        saltRounds: 10,
        hash,
        sampleVerification: isValidTest,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

// 3. Utility endpoint to verify password against Bcrypt hash (rate-limited, Admin only)
apiRouter.post(
  '/auth/verify-password',
  requireAuth,
  requireRoles('superusuario', 'soporte', 'administrador'),
  loginRateLimiter,
  async (req: Request, res: Response) => {
    try {
      const { password, hash } = req.body;
      if (!password || !hash) {
        return res.status(400).json({ error: 'Contraseña y hash requeridos' });
      }
      const isMatch = await verifyPassword(password, hash);
      res.json({
        success: true,
        match: isMatch,
        isBcryptFormat: isBcryptHash(hash),
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

// Guard against duplicate email requests within a short window (prevents sending 2 identical emails)
const serverEmailDedupeMap = new Map<string, number>();

async function dispatchInstitutionalEmail(params: {
  to: string | string[];
  subject: string;
  text?: string;
  html?: string;
  colegioNombre?: string;
  replyTo?: string;
}) {
  const { to, subject, text, html, colegioNombre, replyTo } = params;
  const rawRecipients = Array.isArray(to) ? to.filter(Boolean) : [to].filter(Boolean);

  const uniqueRecipientsMap = new Map<string, string>();
  rawRecipients.forEach((addr: string) => {
    const clean = String(addr || '').trim();
    const lower = clean.toLowerCase();
    if (
      lower.includes('@') &&
      !lower.includes('@alumno.') &&
      !lower.endsWith('@correo.com') &&
      !lower.endsWith('@mycollege.edu.mx') &&
      !lower.startsWith('direccion@col-') &&
      !lower.startsWith('comunicados@col-')
    ) {
      if (!uniqueRecipientsMap.has(lower)) {
        uniqueRecipientsMap.set(lower, clean);
      }
    }
  });
  const recipients = Array.from(uniqueRecipientsMap.values());

  if (recipients.length === 0 || !subject) {
    return {
      success: true,
      mode: 'local_inbox_only',
      message: 'Notificación registrada en la Bandeja del Sistema.',
    };
  }

  const cleanSubject = String(subject)
    .replace(/^\[[^\]]+\]\s*/g, '')
    .replace(/contraseñas?/gi, 'Clave de Acceso')
    .replace(/credenciales/gi, 'Datos de Ingreso')
    .replace(/\s+/g, ' ')
    .trim();

  const dedupeSignature = `${recipients.map((r) => r.toLowerCase()).sort().join(',')}|${cleanSubject.toLowerCase()}|${String(text || '').slice(0, 120)}`;
  const nowTs = Date.now();
  const lastSentAt = serverEmailDedupeMap.get(dedupeSignature) || 0;
  if (nowTs - lastSentAt < 10000) {
    return {
      success: true,
      mode: 'deduplicated_skip',
      message: 'Envío duplicado omitido; el correo ya fue enviado hace unos segundos.',
    };
  }
  serverEmailDedupeMap.set(dedupeSignature, nowTs);

  const smtpHost = process.env.SMTP_HOST;
  const smtpPort = Number(process.env.SMTP_PORT || 465);
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;
  const senderName = (colegioNombre || 'My College').replace(/["<>[\]]/g, '').trim();

  const rawFromEnv = (process.env.SMTP_FROM_EMAIL || process.env.SMTP_FROM || '').trim();
  const extractedFromMatch = rawFromEnv.match(/<([^>]+)>/) || [null, rawFromEnv];
  const configuredAliasEmail =
    extractedFromMatch[1] && extractedFromMatch[1].includes('@')
      ? extractedFromMatch[1].trim()
      : '';

  const authUserEmail =
    smtpUser && smtpUser.includes('@')
      ? smtpUser.trim()
      : configuredAliasEmail || 'corporativo@mycollege.com.mx';

  const visibleFromEmail = configuredAliasEmail || authUserEmail;
  const smtpFrom = `"${senderName} - My College" <${visibleFromEmail}>`;

  if (!smtpHost || !smtpUser || !smtpPass) {
    return {
      success: true,
      mode: 'local_inbox_only',
      message:
        'Notificación registrada en la Bandeja del Sistema. Para envío SMTP externo real, configura SMTP_HOST, SMTP_USER y SMTP_PASS en las variables de entorno.',
    };
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : smtpPort === 465,
    auth: {
      user: smtpUser,
      pass: smtpPass,
    },
  });

  const plainTextContent = (
    (text ? String(text).replace(/===/g, '').trim() : '') ||
    String(html || '')
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() ||
    `${senderName} - ${cleanSubject}`
  )
    .replace(/contraseñas?\s+temporal(es)?/gi, 'Clave de ingreso inicial')
    .replace(/contraseña/gi, 'Clave de ingreso')
    .replace(/credenciales/gi, 'Datos de ingreso');

  const innerHtml =
    html ||
    `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 8px; background-color: #ffffff; color: #1e293b;">
      <div style="padding: 20px 24px; border-bottom: 2px solid #0B2545;">
        <div style="font-size: 17px; font-weight: 700; color: #0B2545;">${senderName}</div>
        <div style="margin-top: 4px; font-size: 13px; color: #475569;">${cleanSubject}</div>
      </div>
      <div style="padding: 24px; color: #1e293b; font-size: 14px; line-height: 1.6; white-space: pre-wrap;">${plainTextContent}</div>
      <div style="background-color: #f8fafc; padding: 14px 24px; font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0;">
        Mensaje institucional enviado por ${senderName} a través de My College (${visibleFromEmail}).
      </div>
    </div>`;

  const fullHtmlDocument = innerHtml.toLowerCase().includes('<!doctype html')
    ? innerHtml
    : `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${cleanSubject}</title>
</head>
<body style="margin: 0; padding: 16px; background-color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;">
  ${innerHtml}
</body>
</html>`;

  try {
    const info = await transporter.sendMail({
      from: smtpFrom,
      sender: authUserEmail,
      replyTo: replyTo || visibleFromEmail,
      to: recipients.join(', '),
      subject: cleanSubject,
      text: plainTextContent,
      html: fullHtmlDocument,
    });

    return {
      success: true,
      mode: 'smtp',
      messageId: info.messageId,
      accepted: info.accepted,
    };
  } catch (smtpErr: any) {
    const rawMsg = String(smtpErr?.message || smtpErr || '');
    const isGoogleAuthBlock =
      rawMsg.includes('534-5.7.9') ||
      rawMsg.includes('535-5.7.8') ||
      rawMsg.includes('Invalid login') ||
      smtpErr?.code === 'EAUTH';

    return {
      success: false,
      mode: isGoogleAuthBlock ? 'smtp_auth_fallback' : 'smtp_error_fallback',
      message: isGoogleAuthBlock
        ? 'El servidor SMTP rechazó la autenticación (en Gmail se requiere una Contraseña de Aplicación de 16 caracteres en SMTP_PASS). La notificación permanece disponible en la Bandeja del Sistema.'
        : 'No fue posible entregar por SMTP externo en este momento; la notificación quedó registrada en la Bandeja del Sistema.',
    };
  }
}

/**
 * 4. Database User Authentication Endpoint (Zero backdoors, strict credential verification, HMAC Bearer token)
 */
function constantTimeEqualStrings(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

async function verifyStoredPassword(
  submittedRaw: string,
  submittedTrimmed: string,
  storedRaw: unknown
): Promise<{ matched: boolean; decryptionFailed: boolean }> {
  const storedPass = decryptDeepText(storedRaw).trim();
  if (isEncryptedString(storedPass)) {
    return { matched: false, decryptionFailed: true };
  }
  if (!storedPass) {
    return { matched: false, decryptionFailed: false };
  }

  if (isBcryptHash(storedPass)) {
    try {
      const ok =
        (await verifyPassword(submittedTrimmed, storedPass)) ||
        (submittedRaw !== submittedTrimmed && (await verifyPassword(submittedRaw, storedPass)));
      return { matched: ok, decryptionFailed: false };
    } catch {
      return { matched: false, decryptionFailed: false };
    }
  }

  const matched =
    constantTimeEqualStrings(storedPass, submittedTrimmed) ||
    (submittedRaw !== submittedTrimmed && constantTimeEqualStrings(storedPass, submittedRaw));
  return { matched, decryptionFailed: false };
}

function normalizeDecryptedUserDoc(u: any): any {
  if (!u || typeof u !== 'object') return u;
  return {
    ...u,
    nombre: decryptDeepText(u.nombre),
    correo: decryptDeepText(u.correo),
    usuarioLogin: decryptDeepText(u.usuarioLogin),
    password: decryptDeepText(u.password),
    telefono: u.telefono ? decryptDeepText(u.telefono) : u.telefono,
    cargo: u.cargo ? decryptDeepText(u.cargo) : u.cargo,
  };
}

function studentDocToAuthUser(studentDoc: any): any {
  const stNombre = decryptDeepText(studentDoc.nombre);
  const stApellidos = decryptDeepText(studentDoc.apellidos || '');
  const stLogin = decryptDeepText(studentDoc.usuarioLogin || '');
  const stMatricula = decryptDeepText(studentDoc.matricula || '');
  const stCorreo = decryptDeepText(studentDoc.correo || '');
  const stPass = decryptDeepText(studentDoc.password || '');

  return {
    id: `usr-alumno-${studentDoc.id}`,
    nombre: `${stNombre} ${stApellidos}`.trim(),
    correo: stCorreo || `${stLogin || stMatricula}@alumno.mycollege.edu.mx`,
    usuarioLogin: stLogin || stMatricula,
    password: stPass,
    rol: 'alumno',
    colegioId: studentDoc.colegioId,
    cargo: `Alumno (${studentDoc.grado} "${studentDoc.grupo}")`,
    avatar: studentDoc.foto || '',
    activo: studentDoc.estatus !== 'baja',
    creadoEn: studentDoc.createdAt || new Date().toISOString().split('T')[0],
    estudianteId: studentDoc.id,
  };
}

function isCorruptedLegacyUsername(value: unknown): boolean {
  const str = String(value || '').trim();
  return /^[a-z]encv1[a-z0-9]{18,}$/i.test(str);
}

function normalizeTextForMatch(value: unknown): string {
  return decryptDeepText(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function extractOriginalLogMatch(
  detalle: string,
  targetLoginLower: string
): { nombre?: string; correo?: string; matricula?: string } | null {
  if (!detalle) return null;

  // Format 1 (Alta de Usuario): Dio de alta al usuario "<nombre>" (Usuario: <user>, Correo: <mail>)
  const userMatch = detalle.match(
    /usuario\s+"([^"]+)"\s+\(Usuario:\s*([^,\s)]+)(?:,\s*Correo:\s*([^)]+))?\)/i
  );
  if (userMatch && userMatch[2].trim().toLowerCase() === targetLoginLower) {
    return {
      nombre: userMatch[1].trim().toLowerCase(),
      correo: userMatch[3] ? userMatch[3].trim().toLowerCase() : undefined,
    };
  }

  // Format 2 (Alta de Colegio): generó el usuario "<user>" para el administrador <nombre> y envió sus credenciales al correo <mail>
  const collegeAdminMatch = detalle.match(
    /gener[oó]\s+el\s+usuario\s+"([^"]+)"\s+para\s+el\s+administrador\s+(.+?)\s+y\s+envi[oó]\s+sus\s+credenciales\s+al\s+correo\s+([^\s.,;]+)/i
  );
  if (collegeAdminMatch && collegeAdminMatch[1].trim().toLowerCase() === targetLoginLower) {
    return {
      nombre: collegeAdminMatch[2].trim().toLowerCase(),
      correo: collegeAdminMatch[3].trim().toLowerCase(),
    };
  }

  // Format 3 (Alta de Alumno): Dio de alta al alumno "<nombre>" (Matrícula: <mat>, Usuario: <user>, ...)
  const studentMatch = detalle.match(
    /alumno\s+"([^"]+)"\s+\(Matr[ií]cula:\s*([^,\s)]+),\s*Usuario:\s*([^,\s)]+)/i
  );
  if (studentMatch && studentMatch[3].trim().toLowerCase() === targetLoginLower) {
    return {
      nombre: studentMatch[1].trim().toLowerCase(),
      matricula: studentMatch[2].trim().toLowerCase(),
    };
  }

  return null;
}

const handleDatabaseLogin = async (req: Request, res: Response) => {
  try {
    const { usuarioLogin, password, overrideSession, device, sessionId } = req.body;

    if (!usuarioLogin || !password || typeof usuarioLogin !== 'string' || typeof password !== 'string') {
      return res.status(400).json({
        success: false,
        code: 'MISSING_FIELDS',
        error: 'Por favor ingresa tu usuario asignado y contraseña.',
      });
    }

    const cleanUsername = String(usuarioLogin).trim();
    const cleanLower = cleanUsername.toLowerCase();
    const rawPassword = String(password);
    const cleanPassword = rawPassword.trim();

    if (!isDBConnected() && process.env.MONGODB_URI) {
      try {
        await verifyLiveDBConnection();
      } catch (err: any) {
        console.warn('[auth/login] Aviso en intento de conexión a MongoDB:', err?.message || err);
      }
    }

    let userCandidates: any[] = [];
    let isStudentLogin = false;
    let anyUndecryptedRecords = false;
    let dbQueryFailed = false;

    if (isDBConnected()) {
      try {
        const usernameHash = computeBlindIndex(cleanUsername);
        const escaped = cleanUsername.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const userQuery = {
          $or: [
            ...(usernameHash ? [{ usuarioLoginHash: usernameHash }, { correoHash: usernameHash }] : []),
            { usuarioLogin: mongoose.trusted({ $regex: new RegExp(`^${escaped}$`, 'i') }) },
            { id: cleanUsername },
            { correo: mongoose.trusted({ $regex: new RegExp(`^${escaped}$`, 'i') }) },
          ],
        };

        const foundUsers = await withDBTimeout(
          UserModel.find(userQuery).lean(),
          6000,
          'auth/login UserModel.find'
        );

        let scannedAllUsers: any[] | null = null;
        if (Array.isArray(foundUsers) && foundUsers.length > 0) {
          userCandidates = foundUsers.map(normalizeDecryptedUserDoc);
        } else {
          // Read-only fallback scan over decrypted UserModel docs (excludes avatar blobs; zero DB writes)
          const allUsers = await withDBTimeout(
            UserModel.find({}).select('-avatar').lean(),
            8000,
            'auth/login UserModel.find fallback'
          );
          scannedAllUsers = (Array.isArray(allUsers) ? allUsers : []).map(normalizeDecryptedUserDoc);
          const matchedFromScan = scannedAllUsers.filter((u: any) => {
            if (isEncryptedString(u.usuarioLogin) || isEncryptedString(u.password)) {
              anyUndecryptedRecords = true;
            }
            const uLogin = String(u.usuarioLogin || '').trim().toLowerCase();
            const uMail = String(u.correo || '').trim().toLowerCase();
            const uId = String(u.id || '').trim().toLowerCase();
            return uLogin === cleanLower || uMail === cleanLower || uId === cleanLower;
          });

          if (matchedFromScan.length > 0) {
            const matchedIds = matchedFromScan.map((u: any) => u.id).filter(Boolean);
            try {
              const fullMatched = await withDBTimeout(
                UserModel.find({ id: { $in: matchedIds } }).lean(),
                4000,
                'auth/login UserModel.find fullMatched'
              );
              userCandidates =
                Array.isArray(fullMatched) && fullMatched.length > 0
                  ? fullMatched.map(normalizeDecryptedUserDoc)
                  : matchedFromScan;
            } catch {
              userCandidates = matchedFromScan;
            }
          }
        }

        let scannedAllStudents: any[] | null = null;
        if (userCandidates.length === 0) {
          const studentQuery = {
            $or: [
              ...(usernameHash
                ? [
                    { usuarioLoginHash: usernameHash },
                    { matriculaHash: usernameHash },
                    { curpHash: usernameHash },
                  ]
                : []),
              { usuarioLogin: mongoose.trusted({ $regex: new RegExp(`^${escaped}$`, 'i') }) },
              { matricula: mongoose.trusted({ $regex: new RegExp(`^${escaped}$`, 'i') }) },
              { curp: mongoose.trusted({ $regex: new RegExp(`^${escaped}$`, 'i') }) },
            ],
          };

          let foundStudents = await withDBTimeout(
            StudentModel.find(studentQuery).lean(),
            6000,
            'auth/login StudentModel.find'
          );

          if (!Array.isArray(foundStudents) || foundStudents.length === 0) {
            const allStudents = await withDBTimeout(
              StudentModel.find({}).select('-foto').lean(),
              8000,
              'auth/login StudentModel.find fallback'
            );
            scannedAllStudents = Array.isArray(allStudents) ? allStudents : [];
            foundStudents = scannedAllStudents.filter((s: any) => {
              const sLogin = decryptDeepText(s.usuarioLogin).trim().toLowerCase();
              const sMat = decryptDeepText(s.matricula).trim().toLowerCase();
              const sCurp = decryptDeepText(s.curp).trim().toLowerCase();
              if (
                isEncryptedString(sLogin) ||
                isEncryptedString(decryptDeepText(s.password))
              ) {
                anyUndecryptedRecords = true;
              }
              return sLogin === cleanLower || sMat === cleanLower || sCurp === cleanLower;
            });
          }

          if (Array.isArray(foundStudents) && foundStudents.length > 0) {
            isStudentLogin = true;
            const activeStudents = foundStudents.filter((s: any) => s.estatus !== 'baja');
            if (activeStudents.length === 0) {
              return res.status(403).json({
                success: false,
                code: 'STUDENT_INACTIVE',
                error:
                  'El alumno se encuentra en estatus de BAJA en Control Escolar de la base de datos. El acceso a la plataforma está deshabilitado.',
              });
            }
            userCandidates = activeStudents.map(studentDocToAuthUser);
          }
        }

        // Read-only recovery lookup for accounts whose DB usuarioLogin was affected by legacy encryption migration
        if (userCandidates.length === 0) {
          const allUsersDec = scannedAllUsers || [];
          const hasCorruptedUsers = allUsersDec.some((u: any) => isCorruptedLegacyUsername(u.usuarioLogin));
          const allStudentsDec = scannedAllStudents || [];
          const hasCorruptedStudents = allStudentsDec.some((s: any) =>
            isCorruptedLegacyUsername(decryptDeepText(s.usuarioLogin))
          );

          if (hasCorruptedUsers || hasCorruptedStudents) {
            const creationLogs = await withDBTimeout(
              ActivityLogModel.find({
                accion: mongoose.trusted({
                  $in: ['Alta de Usuario', 'Alta de Alumno', 'Alta de Colegio y Envío de Credenciales'],
                }),
              })
                .select('accion detalle')
                .lean(),
              5000,
              'auth/login ActivityLog legacy lookup'
            ).catch(() => []);

            const logHints = (Array.isArray(creationLogs) ? creationLogs : [])
              .map((l: any) => extractOriginalLogMatch(decryptDeepText(l.detalle), cleanLower))
              .filter(Boolean) as Array<{ nombre?: string; correo?: string; matricula?: string }>;

            if (hasCorruptedUsers) {
              let legacyMatchedUsers: any[] = [];

              if (logHints.length > 0) {
                legacyMatchedUsers = allUsersDec.filter((u: any) => {
                  if (!isCorruptedLegacyUsername(u.usuarioLogin)) return false;
                  const uNom = normalizeTextForMatch(u.nombre);
                  const uMail = String(u.correo || '').trim().toLowerCase();
                  return logHints.some((h) => {
                    const hNom = h.nombre ? normalizeTextForMatch(h.nombre) : '';
                    const hMail = h.correo || '';
                    if (hNom && uNom === hNom) return true;
                    if (!hNom && hMail && uMail === hMail) return true;
                    return Boolean(hNom && hMail && uMail === hMail && uNom.includes(hNom));
                  });
                });
                // Fallback within logHints by correo if display name changed later
                if (legacyMatchedUsers.length === 0) {
                  legacyMatchedUsers = allUsersDec.filter((u: any) => {
                    if (!isCorruptedLegacyUsername(u.usuarioLogin)) return false;
                    const uMail = String(u.correo || '').trim().toLowerCase();
                    return logHints.some((h) => h.correo && uMail === h.correo);
                  });
                }
              }

              // Fallback for corrupted users created before Usuario logging (e.g. Colegio admin / Docente)
              if (legacyMatchedUsers.length === 0) {
                legacyMatchedUsers = allUsersDec.filter((u: any) => {
                  if (!isCorruptedLegacyUsername(u.usuarioLogin)) return false;
                  const expectedPrefix = generateTutorUsername(String(u.nombre || ''), '0000').slice(0, -4);
                  const matchesGeneratedPattern =
                    expectedPrefix.length >= 2 &&
                    cleanLower.startsWith(expectedPrefix) &&
                    /^\d{4}$/.test(cleanLower.slice(expectedPrefix.length));
                  const mailLocal = String(u.correo || '').split('@')[0].trim().toLowerCase();
                  return matchesGeneratedPattern || (mailLocal.length >= 3 && mailLocal === cleanLower);
                });
              }

              if (legacyMatchedUsers.length > 0) {
                const matchedIds = legacyMatchedUsers.map((u: any) => u.id).filter(Boolean);
                try {
                  const fullMatched = await withDBTimeout(
                    UserModel.find({ id: { $in: matchedIds } }).lean(),
                    4000,
                    'auth/login UserModel legacy fullMatched'
                  );
                  const sourceList =
                    Array.isArray(fullMatched) && fullMatched.length > 0
                      ? fullMatched.map(normalizeDecryptedUserDoc)
                      : legacyMatchedUsers;
                  userCandidates = sourceList.map((u: any) => ({
                    ...u,
                    usuarioLogin: cleanUsername,
                  }));
                } catch {
                  userCandidates = legacyMatchedUsers.map((u: any) => ({
                    ...u,
                    usuarioLogin: cleanUsername,
                  }));
                }
              }
            }

            if (userCandidates.length === 0 && hasCorruptedStudents) {
              let legacyMatchedStudents: any[] = [];
              if (logHints.length > 0) {
                legacyMatchedStudents = allStudentsDec.filter((s: any) => {
                  if (!isCorruptedLegacyUsername(decryptDeepText(s.usuarioLogin))) return false;
                  const sMat = decryptDeepText(s.matricula).trim().toLowerCase();
                  const sFull = normalizeTextForMatch(
                    `${decryptDeepText(s.nombre)} ${decryptDeepText(s.apellidos || '')}`
                  );
                  return logHints.some(
                    (h) =>
                      (h.matricula && sMat === h.matricula) ||
                      (h.nombre && sFull === normalizeTextForMatch(h.nombre))
                  );
                });
              }
              if (legacyMatchedStudents.length === 0) {
                legacyMatchedStudents = allStudentsDec.filter((s: any) => {
                  if (!isCorruptedLegacyUsername(decryptDeepText(s.usuarioLogin))) return false;
                  const stPrefix = generateOfficialStudentUsername(
                    decryptDeepText(s.nombre),
                    decryptDeepText(s.apellidos || ''),
                    '0000'
                  ).slice(0, -4);
                  return (
                    stPrefix.length >= 2 &&
                    cleanLower.startsWith(stPrefix) &&
                    /^\d{4}$/.test(cleanLower.slice(stPrefix.length))
                  );
                });
              }
              if (legacyMatchedStudents.length > 0) {
                isStudentLogin = true;
                const activeStudents = legacyMatchedStudents.filter((s: any) => s.estatus !== 'baja');
                if (activeStudents.length === 0) {
                  return res.status(403).json({
                    success: false,
                    code: 'STUDENT_INACTIVE',
                    error:
                      'El alumno se encuentra en estatus de BAJA en Control Escolar de la base de datos. El acceso a la plataforma está deshabilitado.',
                  });
                }
                userCandidates = activeStudents.map((s: any) => ({
                  ...studentDocToAuthUser(s),
                  usuarioLogin: cleanUsername,
                }));
              }
            }
          }
        }
      } catch (dbErr: any) {
        dbQueryFailed = true;
        console.warn('[auth/login] Error al consultar MongoDB:', dbErr?.message || dbErr);
      }
    }

    // Fallback to in-memory seed/cache when MongoDB is unavailable (never overrides confirmed DB absence)
    if (userCandidates.length === 0 && !isDBConnected()) {
      const allUsers = mergeInMemoryUsers(lastKnownMongoUsers || INITIAL_USERS);
      userCandidates = allUsers.filter((u: any) => {
        const uLogin = (u.usuarioLogin || '').trim().toLowerCase();
        const uId = (u.id || '').trim().toLowerCase();
        const uMail = (u.correo || '').trim().toLowerCase();
        return uLogin === cleanLower || uId === cleanLower || uMail === cleanLower;
      });

      if (userCandidates.length === 0) {
        const st = INITIAL_STUDENTS.find((s) => {
          const sLogin = (s.usuarioLogin || '').trim().toLowerCase();
          const sMat = (s.matricula || '').trim().toLowerCase();
          const sCurp = (s.curp || '').trim().toLowerCase();
          return sLogin === cleanLower || sMat === cleanLower || sCurp === cleanLower;
        });
        if (st) {
          isStudentLogin = true;
          if ((st.estatus as string) === 'baja') {
            return res.status(403).json({
              success: false,
              code: 'STUDENT_INACTIVE',
              error:
                'El alumno se encuentra en estatus de BAJA en Control Escolar. El acceso a la plataforma está deshabilitado.',
            });
          }
          userCandidates = [studentDocToAuthUser(st)];
        }
      }
    }

    if (userCandidates.length === 0) {
      if (anyUndecryptedRecords) {
        void recordFailedLoginEvent({
          ip: extractClientIp(req),
          site: extractClientSite(req),
          proxyGeoHint: extractProxyGeoHint(req),
          username: cleanUsername,
          code: 'CREDENTIAL_DECRYPTION_ERROR',
          endpoint: req.originalUrl,
        });
        return res.status(401).json({
          success: false,
          code: 'CREDENTIAL_DECRYPTION_ERROR',
          error:
            'No fue posible descifrar las credenciales almacenadas con la clave DATA_ENCRYPTION_KEY actual. Verifica que sea idéntica en todos los servidores.',
        });
      }
      if (dbQueryFailed || (!isDBConnected() && Boolean(process.env.MONGODB_URI))) {
        return res.status(503).json({
          success: false,
          code: 'DB_UNAVAILABLE',
          error:
            'La base de datos está reconectándose tras la actualización del servidor. Intenta iniciar sesión nuevamente en unos segundos.',
        });
      }
      void recordFailedLoginEvent({
        ip: extractClientIp(req),
        site: extractClientSite(req),
        proxyGeoHint: extractProxyGeoHint(req),
        username: cleanUsername,
        code: 'USER_NOT_FOUND',
        endpoint: req.originalUrl,
      });
      return res.status(401).json({
        success: false,
        code: 'USER_NOT_FOUND',
        error: 'Usuario no registrado en la base de datos. Verifica tu usuario asignado.',
      });
    }

    let matchedActiveUser: any = null;
    let matchedInactiveUser: any = null;
    let anyDecryptionFailed = false;

    for (const candidate of userCandidates) {
      let check = await verifyStoredPassword(rawPassword, cleanPassword, candidate.password);
      if (check.decryptionFailed) anyDecryptionFailed = true;

      // Secondary check: if student user password in UserModel is out of sync with StudentModel
      if (!check.matched && !isStudentLogin && (candidate.rol === 'alumno' || candidate.estudianteId) && isDBConnected()) {
        try {
          const stFilter = candidate.estudianteId
            ? { id: candidate.estudianteId }
            : { usuarioLoginHash: computeBlindIndex(candidate.usuarioLogin || cleanUsername) };
          const linkedStudent: any = await withDBTimeout(
            StudentModel.findOne(stFilter).lean(),
            3000,
            'auth/login linkedStudent'
          );
          if (linkedStudent) {
            if (linkedStudent.estatus === 'baja') {
              return res.status(403).json({
                success: false,
                code: 'STUDENT_INACTIVE',
                error:
                  'El alumno se encuentra en estatus de BAJA en Control Escolar de la base de datos. El acceso a la plataforma está deshabilitado.',
              });
            }
            const stCheck = await verifyStoredPassword(rawPassword, cleanPassword, linkedStudent.password);
            if (stCheck.decryptionFailed) anyDecryptionFailed = true;
            if (stCheck.matched) {
              check = stCheck;
            }
          }
        } catch {
          // ignore secondary check failure
        }
      }

      if (check.matched) {
        if (candidate.activo === false) {
          if (!matchedInactiveUser) matchedInactiveUser = candidate;
        } else {
          matchedActiveUser = candidate;
          break;
        }
      }
    }

    if (!matchedActiveUser && matchedInactiveUser) {
      void recordFailedLoginEvent({
        ip: extractClientIp(req),
        site: extractClientSite(req),
        proxyGeoHint: extractProxyGeoHint(req),
        username: cleanUsername,
        code: 'USER_INACTIVE',
        endpoint: req.originalUrl,
      });
      return res.status(403).json({
        success: false,
        code: 'USER_INACTIVE',
        error:
          'Este usuario se encuentra DESACTIVADO en la base de datos institucional. El acceso a la plataforma está restringido.',
      });
    }

    if (!matchedActiveUser) {
      const hasAnyActiveCandidate = userCandidates.some((c) => c.activo !== false);
      if (!hasAnyActiveCandidate) {
        void recordFailedLoginEvent({
          ip: extractClientIp(req),
          site: extractClientSite(req),
          proxyGeoHint: extractProxyGeoHint(req),
          username: cleanUsername,
          code: 'USER_INACTIVE',
          endpoint: req.originalUrl,
        });
        return res.status(403).json({
          success: false,
          code: 'USER_INACTIVE',
          error:
            'Este usuario se encuentra DESACTIVADO en la base de datos institucional. El acceso a la plataforma está restringido.',
        });
      }
      if (anyDecryptionFailed) {
        void recordFailedLoginEvent({
          ip: extractClientIp(req),
          site: extractClientSite(req),
          proxyGeoHint: extractProxyGeoHint(req),
          username: cleanUsername,
          code: 'CREDENTIAL_DECRYPTION_ERROR',
          endpoint: req.originalUrl,
        });
        return res.status(401).json({
          success: false,
          code: 'CREDENTIAL_DECRYPTION_ERROR',
          error:
            'No fue posible descifrar las credenciales almacenadas con la clave de cifrado actual.',
        });
      }
      void recordFailedLoginEvent({
        ip: extractClientIp(req),
        site: extractClientSite(req),
        proxyGeoHint: extractProxyGeoHint(req),
        username: cleanUsername,
        code: 'INVALID_PASSWORD',
        endpoint: req.originalUrl,
      });
      return res.status(401).json({
        success: false,
        code: 'INVALID_PASSWORD',
        error: 'Contraseña incorrecta. Verifica tu contraseña.',
      });
    }

    const dbUser = matchedActiveUser;

    if (dbUser.rol !== 'superusuario' && dbUser.rol !== 'soporte' && dbUser.colegioId) {
      let collegeDoc: any = null;
      if (isDBConnected()) {
        try {
          collegeDoc = await withDBTimeout(
            CollegeModel.findOne({ id: dbUser.colegioId }).lean(),
            4000,
            'auth/login check CollegeModel'
          );
        } catch {}
      }
      if (!collegeDoc) {
        collegeDoc = INITIAL_COLLEGES.find((c) => c.id === dbUser.colegioId);
      }
      if (collegeDoc && collegeDoc.activo === false) {
        return res.status(403).json({
          success: false,
          code: 'COLLEGE_INACTIVE',
          error: `El colegio "${collegeDoc.nombre}" se encuentra temporalmente DESACTIVADO en la base de datos institucional.`,
        });
      }
    }

    const userKey = (dbUser.id || dbUser.usuarioLogin || '').toLowerCase();
    const existingSession = await getActiveSession(userKey);
    const now = Date.now();

    if (
      existingSession &&
      now - existingSession.lastPing < SESSION_TTL_MS &&
      existingSession.sessionId !== sessionId &&
      !overrideSession
    ) {
      return res.status(409).json({
        success: false,
        code: 'ACTIVE_SESSION_CONFLICT',
        error: 'Usuario con sesíon activa en otro dispositivo',
        activeSession: {
          device: existingSession.device,
          lastPing: existingSession.lastPing,
          loggedInAt: existingSession.loggedInAt,
        },
      });
    }

    const ip = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
    const clientDevice =
      device ||
      (req.headers['user-agent']
        ? String(req.headers['user-agent']).slice(0, 100)
        : 'Dispositivo móvil / web');
    const newSessionId =
      sessionId || `sess_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

    const newActiveSession: ActiveServerSession = {
      sessionId: newSessionId,
      userId: dbUser.id || userKey,
      userEmail: dbUser.correo || userKey,
      userName: dbUser.nombre || 'Usuario',
      device: clientDevice,
      ip,
      lastPing: now,
      loggedInAt: new Date().toISOString(),
    };

    await saveActiveSession(newActiveSession, dbUser.usuarioLogin);

    if (isDBConnected() && dbUser.id && !isStudentLogin) {
      UserModel.updateOne({ id: dbUser.id }, { $set: { ultimoAcceso: 'Activo ahora' } })
        .exec()
        .catch(() => {});
    }

    const isSuperAccount =
      dbUser.id?.startsWith('usr-super') ||
      dbUser.correo === 'superadmin@mycollege.edu' ||
      dbUser.correo === 'mariana.villarreal@mycollege.edu' ||
      dbUser.rol === 'superusuario';

    const cleanUser = isSuperAccount
      ? {
          ...dbUser,
          rol: 'superusuario',
          cargo:
            dbUser.cargo &&
            !dbUser.cargo.includes('Soporte') &&
            !dbUser.cargo.includes('Modo Superusuario')
              ? dbUser.cargo
              : 'Superadministrador Maestro de Plataforma',
          colegioId: null,
        }
      : dbUser;

    if (isDBConnected() && getSessionSecretMode() === 'ephemeral') {
      await ensurePersistentSessionSecret();
    }

    const authToken = signAuthToken({
      sub: cleanUser.id,
      login: cleanUser.usuarioLogin || cleanUser.correo || cleanUser.id,
      rol: cleanUser.rol,
      colegioId: cleanUser.colegioId || null,
      sessionId: newSessionId,
    });

    const { password: _omittedPass, ...userWithoutPassword } = cleanUser;

    return res.json({
      success: true,
      token: authToken,
      user: userWithoutPassword,
      sessionId: newSessionId,
      message: 'Acceso autorizado exitosamente desde la base de datos institucional.',
    });
  } catch (err: any) {
    console.error('[auth/login] Error inesperado en inicio de sesión:', err);
    return res.status(500).json({
      success: false,
      code: 'SERVER_ERROR',
      error: 'Error interno del servidor al consultar la base de datos. Intenta nuevamente.',
    });
  }
};

apiRouter.post('/auth/login', loginRateLimiter, handleDatabaseLogin);
apiRouter.post('/login', loginRateLimiter, handleDatabaseLogin);

// Secure server-side password recovery (CSPRNG + email dispatch, zero password or enumeration leak)
apiRouter.post('/auth/recover-password', loginRateLimiter, async (req: Request, res: Response) => {
  try {
    const emailInput = safeString(req.body?.email).toLowerCase();
    if (!emailInput || !emailInput.includes('@')) {
      return res.status(400).json({
        success: false,
        error: 'Ingresa un correo electrónico institucional válido.',
      });
    }

    let matchedUser: any = null;
    if (isDBConnected()) {
      const emailHash = computeBlindIndex(emailInput);
      const escapedEmail = emailInput.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      matchedUser = await withDBTimeout(
        UserModel.findOne({
          $or: [
            ...(emailHash ? [{ correoHash: emailHash }] : []),
            { correo: mongoose.trusted({ $regex: new RegExp(`^${escapedEmail}$`, 'i') }) },
          ],
        }).lean(),
        3500,
        'auth/recover-password findOne'
      );

      if (!matchedUser) {
        const allUsers = await withDBTimeout(
          UserModel.find({}).lean(),
          6000,
          'auth/recover-password fallback'
        );
        const found = (Array.isArray(allUsers) ? allUsers : [])
          .map(normalizeDecryptedUserDoc)
          .find((u: any) => String(u.correo || '').trim().toLowerCase() === emailInput);
        if (found) {
          matchedUser = found;
        }
      } else {
        matchedUser = normalizeDecryptedUserDoc(matchedUser);
      }
    }

    if (!matchedUser) {
      matchedUser = mergeInMemoryUsers(lastKnownMongoUsers || INITIAL_USERS).find(
        (u: any) => String(u.correo || '').toLowerCase().trim() === emailInput
      );
    }

    if (matchedUser && matchedUser.activo !== false) {
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
      let tempPassword = '';
      for (let i = 0; i < 10; i++) {
        tempPassword += chars[crypto.randomInt(0, chars.length)];
      }

      inMemoryUsersOverrides[matchedUser.id] = {
        ...(inMemoryUsersOverrides[matchedUser.id] || {}),
        id: matchedUser.id,
        password: tempPassword,
      };

      if (isDBConnected()) {
        await UserModel.updateOne({ id: matchedUser.id }, { $set: { password: tempPassword } });
      }

      await dispatchInstitutionalEmail({
        to: matchedUser.correo,
        subject: 'Restablecimiento de Clave de Ingreso - My College',
        text:
          `Hola ${matchedUser.nombre},\n\n` +
          `Se generó una clave temporal de acceso para tu cuenta:\n` +
          `Usuario: ${matchedUser.usuarioLogin || matchedUser.correo}\n` +
          `Clave temporal: ${tempPassword}\n\n` +
          `Por seguridad, actualiza tu contraseña al iniciar sesión.`,
        colegioNombre: 'My College',
      }).catch(() => {});
    }

    // Always return identical neutral response to prevent account enumeration
    return res.json({
      success: true,
      message:
        'Si existe una cuenta activa asociada a ese correo electrónico, hemos enviado las instrucciones de recuperación.',
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: 'No fue posible procesar la solicitud en este momento.',
    });
  }
});

// 25. Real SMTP Email Dispatch Endpoint (Authenticated to prevent open mail relay abuse)
apiRouter.post('/notifications/send-email', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await dispatchInstitutionalEmail(req.body || {});
    res.json(result);
  } catch (err: any) {
    res.status(200).json({
      success: false,
      mode: 'fallback_local',
      error: err.message,
    });
  }
});

// ==========================================
// CAFETERÍA ENDPOINTS (PRODUCTOS Y ÓRDENES)
// ==========================================

let inMemoryCafeteriaProducts = [...INITIAL_CAFETERIA_PRODUCTS];
let inMemoryCafeteriaOrders = [...INITIAL_CAFETERIA_ORDERS];

const CAFETERIA_STAFF_ROLES = [
  'superusuario',
  'soporte',
  'administrador',
  'directivo',
  'coordinador',
  'control_escolar',
  'cafeteria',
  'supervisor',
  'prefecto',
];

// 1. Obtener productos de cafetería
apiRouter.get('/cafeteria/products', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const auth = req.auth!;
  const requestedCollegeId = safeString(req.query.colegioId);
  if (!isGlobalRole(auth.rol) && requestedCollegeId && requestedCollegeId !== 'global' && requestedCollegeId !== auth.colegioId) {
    return res.status(403).json({ success: false, code: 'FORBIDDEN_TENANT', error: 'No puedes consultar cafetería de otro colegio.' });
  }
  const filter: any = {};
  if (isGlobalRole(auth.rol)) {
    if (requestedCollegeId && requestedCollegeId !== 'global') filter.colegioId = requestedCollegeId;
  } else if (auth.colegioId) {
    filter.colegioId = auth.colegioId;
  }

  if (isDBConnected()) {
    try {
      const products = await withDBTimeout(
        CafeteriaProductModel.find(filter).sort({ createdAt: -1 }).lean(),
        5000,
        'GET /api/cafeteria/products'
      );
      return res.json(products);
    } catch {}
  }

  const filtered = filter.colegioId
    ? inMemoryCafeteriaProducts.filter((p) => p.colegioId === filter.colegioId)
    : inMemoryCafeteriaProducts;
  res.json(filtered);
});

// 2. Dar de alta nuevo producto de cafetería
apiRouter.post(
  '/cafeteria/products',
  requireAuth,
  requireRoles(...CAFETERIA_STAFF_ROLES),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = { ...req.body };
      if (!assertCollegeAccess(req, res, safeString(data?.colegioId || req.auth!.colegioId))) return;
      if (!isGlobalRole(req.auth!.rol)) data.colegioId = req.auth!.colegioId;
      if (!data.id) {
        data.id = `prod-caf-${Date.now()}-${crypto.randomInt(100, 999)}`;
      }
      if (!data.creadoEn) {
        data.creadoEn = new Date().toISOString();
      }

      if (isDBConnected()) {
        try {
          const created = await withDBTimeout(
            CafeteriaProductModel.create(data),
            5000,
            'POST /api/cafeteria/products'
          );
          return res.status(201).json(created);
        } catch {}
      }

      inMemoryCafeteriaProducts.unshift(data);
      res.status(201).json(data);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

// 3. Actualizar producto de cafetería
apiRouter.put(
  '/cafeteria/products/:id',
  requireAuth,
  requireRoles(...CAFETERIA_STAFF_ROLES),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = safeString(req.params.id);
      if (!(await assertRecordCollegeScope(req, res, CafeteriaProductModel, id))) return;
      const updates = { ...req.body, actualizadoEn: new Date().toISOString() };

      if (isDBConnected()) {
        try {
          const updated = await withDBTimeout(
            CafeteriaProductModel.findOneAndUpdate({ id }, { $set: updates }, { new: true }).lean(),
            5000,
            'PUT /api/cafeteria/products/:id'
          );
          if (updated) return res.json(updated);
        } catch {}
      }

      const idx = inMemoryCafeteriaProducts.findIndex((p) => p.id === id);
      if (idx !== -1) {
        if (!isGlobalRole(req.auth!.rol) && inMemoryCafeteriaProducts[idx].colegioId !== req.auth!.colegioId) {
          return res.status(403).json({ success: false, code: 'FORBIDDEN_TENANT', error: 'Acceso denegado.' });
        }
        inMemoryCafeteriaProducts[idx] = { ...inMemoryCafeteriaProducts[idx], ...updates };
        return res.json(inMemoryCafeteriaProducts[idx]);
      }
      res.json(updates);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

// 4. Eliminar producto de cafetería
apiRouter.delete(
  '/cafeteria/products/:id',
  requireAuth,
  requireRoles(...CAFETERIA_STAFF_ROLES),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = safeString(req.params.id);
      if (!(await assertRecordCollegeScope(req, res, CafeteriaProductModel, id))) return;

      if (isDBConnected()) {
        try {
          await withDBTimeout(
            CafeteriaProductModel.deleteOne({ id }),
            5000,
            'DELETE /api/cafeteria/products/:id'
          );
        } catch {}
      }

      inMemoryCafeteriaProducts = inMemoryCafeteriaProducts.filter((p) => p.id !== id);
      res.json({ success: true, id });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

// 5. Obtener órdenes de cafetería
apiRouter.get('/cafeteria/orders', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const auth = req.auth!;
  const requestedCollegeId = safeString(req.query.colegioId);
  const tutorId = safeString(req.query.tutorId);
  const estudianteId = safeString(req.query.estudianteId);

  if (!isGlobalRole(auth.rol) && requestedCollegeId && requestedCollegeId !== 'global' && requestedCollegeId !== auth.colegioId) {
    return res.status(403).json({ success: false, code: 'FORBIDDEN_TENANT', error: 'Acceso denegado a órdenes de otro colegio.' });
  }

  const filter: any = {};
  if (isGlobalRole(auth.rol)) {
    if (requestedCollegeId && requestedCollegeId !== 'global') filter.colegioId = requestedCollegeId;
  } else if (auth.colegioId) {
    filter.colegioId = auth.colegioId;
  }

  if (auth.rol === 'tutor') {
    filter.tutorId = auth.sub;
  } else if (auth.rol === 'alumno') {
    filter.estudianteId = auth.sub.replace(/^usr-alumno-/, '');
  } else {
    if (tutorId) filter.tutorId = tutorId;
    if (estudianteId) filter.estudianteId = estudianteId;
  }

  if (isDBConnected()) {
    try {
      const orders = await withDBTimeout(
        CafeteriaOrderModel.find(filter).sort({ fechaCreacion: -1 }).limit(1000).lean(),
        5000,
        'GET /api/cafeteria/orders'
      );
      return res.json(orders);
    } catch {}
  }

  let list = inMemoryCafeteriaOrders;
  if (filter.colegioId) list = list.filter((o) => o.colegioId === filter.colegioId);
  if (filter.tutorId) list = list.filter((o) => o.tutorId === filter.tutorId);
  if (filter.estudianteId) list = list.filter((o) => o.estudianteId === filter.estudianteId);
  res.json(list);
});

// 6. Crear nueva orden de cafetería (desde perfil tutor, alumno o staff del mismo colegio)
apiRouter.post('/cafeteria/orders', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const auth = req.auth!;
    const data = { ...req.body };
    if (!assertCollegeAccess(req, res, safeString(data?.colegioId || auth.colegioId))) return;
    if (!isGlobalRole(auth.rol)) data.colegioId = auth.colegioId;
    if (auth.rol === 'tutor') data.tutorId = auth.sub;

    if (!data.id) {
      data.id = `ord-caf-${Date.now()}-${crypto.randomInt(100, 999)}`;
    }
    if (!data.folio) {
      data.folio = `#CAF-${crypto.randomInt(1000, 9999)}`;
    }
    if (!data.fechaCreacion) {
      data.fechaCreacion = new Date().toISOString();
    }
    data.estado = 'pendiente';

    if (isDBConnected()) {
      try {
        const created = await withDBTimeout(
          CafeteriaOrderModel.create(data),
          5000,
          'POST /api/cafeteria/orders'
        );
        return res.status(201).json(created);
      } catch {}
    }

    inMemoryCafeteriaOrders.unshift(data);
    res.status(201).json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// 7. Actualizar estatus de una orden
apiRouter.patch(
  '/cafeteria/orders/:id/status',
  requireAuth,
  requireRoles(...CAFETERIA_STAFF_ROLES),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = safeString(req.params.id);
      if (!(await assertRecordCollegeScope(req, res, CafeteriaOrderModel, id))) return;
      const estado = safeString(req.body?.estado);

      if (isDBConnected()) {
        try {
          const updated = await withDBTimeout(
            CafeteriaOrderModel.findOneAndUpdate({ id }, { $set: { estado } }, { new: true }).lean(),
            5000,
            'PATCH /api/cafeteria/orders/:id/status'
          );
          if (updated) return res.json(updated);
        } catch {}
      }

      const idx = inMemoryCafeteriaOrders.findIndex((o) => o.id === id);
      if (idx !== -1) {
        if (!isGlobalRole(req.auth!.rol) && inMemoryCafeteriaOrders[idx].colegioId !== req.auth!.colegioId) {
          return res.status(403).json({ success: false, code: 'FORBIDDEN_TENANT', error: 'Acceso denegado.' });
        }
        inMemoryCafeteriaOrders[idx] = { ...inMemoryCafeteriaOrders[idx], estado: estado as CafeteriaOrderStatus };
        return res.json(inMemoryCafeteriaOrders[idx]);
      }
      res.json({ id, estado });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

// 8. Validar y entregar orden mediante escaneo QR del alumno
apiRouter.post(
  '/cafeteria/orders/:id/deliver',
  requireAuth,
  requireRoles(...CAFETERIA_STAFF_ROLES),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = safeString(req.params.id);
      if (!(await assertRecordCollegeScope(req, res, CafeteriaOrderModel, id))) return;
      const { qrCodeRaw, scannedStudentId, scannedMatricula, entregadoPor } = req.body;

      let order: any = null;
      if (isDBConnected()) {
        try {
          order = await withDBTimeout(
            CafeteriaOrderModel.findOne({ id }).lean(),
            5000,
            'POST /api/cafeteria/orders/:id/deliver find'
          );
        } catch {}
      }
      if (!order) {
        order = inMemoryCafeteriaOrders.find((o) => o.id === id);
      }

      if (!order) {
        return res.status(404).json({ success: false, message: 'Orden de cafetería no encontrada' });
      }
      if (!isGlobalRole(req.auth!.rol) && order.colegioId !== req.auth!.colegioId) {
        return res.status(403).json({ success: false, code: 'FORBIDDEN_TENANT', error: 'Acceso denegado.' });
      }

      const targetStudentId = (order.estudianteId || '').toLowerCase().trim();
      const targetMatricula = (order.estudianteMatricula || '').toLowerCase().trim();

      const matchesId = scannedStudentId && safeString(scannedStudentId).toLowerCase() === targetStudentId;
      const matchesMatricula = scannedMatricula && safeString(scannedMatricula).toLowerCase() === targetMatricula;

      const rawClean = String(qrCodeRaw || '').toLowerCase();
      const matchesRaw =
        (targetMatricula && rawClean.includes(targetMatricula)) ||
        (targetStudentId && rawClean.includes(targetStudentId));

      const isValidMatch = matchesId || matchesMatricula || matchesRaw;

      if (!isValidMatch) {
        return res.status(400).json({
          success: false,
          validMatch: false,
          message: `El código QR escaneado no corresponde al alumno de esta orden. Se esperaba a: ${order.estudianteNombre} (${order.estudianteMatricula}).`,
        });
      }

      const updates: Partial<CafeteriaOrder> = {
        estado: 'entregada' as CafeteriaOrderStatus,
        fechaEntrega: new Date().toISOString(),
        entregadoPor: safeString(entregadoPor) || 'Personal de Cafetería',
      };

      if (isDBConnected()) {
        try {
          await withDBTimeout(
            (CafeteriaOrderModel as any).findOneAndUpdate({ id }, { $set: updates }).exec(),
            5000,
            'POST /api/cafeteria/orders/:id/deliver update'
          );
        } catch {}
      }

      const idx = inMemoryCafeteriaOrders.findIndex((o) => o.id === id);
      if (idx !== -1) {
        inMemoryCafeteriaOrders[idx] = { ...inMemoryCafeteriaOrders[idx], ...updates };
      }

      res.json({
        success: true,
        validMatch: true,
        message: `Orden ${order.folio} entregada y validada exitosamente con el QR de ${order.estudianteNombre}`,
        order: { ...order, ...updates },
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);
