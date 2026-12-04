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
  CampusModel,
  SchoolCycleModel,
  CalendarDayModel,
  GroupScheduleModel,
  MonthlyTuitionModel,
  BillingConceptModel,
  EvaluationConceptModel,
  StudentEvaluationModel,
  ActivityLogModel,
  PreenrollmentRequestModel,
  StudentDiscountModel,
  CafeteriaOrderModel,
  ActiveSessionModel,
} from '../models/schemas.js';
import {
  isDataEncryptionEnabled,
  isEncryptedString,
  encryptBulkWriteOps,
  encryptPlainObject,
  decryptPlainObject,
  documentNeedsEncryption,
  type EncryptedModelConfig,
} from '../security/dataEncryption.js';
import {
  COLLEGE_ENCRYPTION_CONFIG,
  USER_ENCRYPTION_CONFIG,
  STUDENT_ENCRYPTION_CONFIG,
  TEACHER_ENCRYPTION_CONFIG,
  GRADE_RECORD_ENCRYPTION_CONFIG,
  INCIDENT_ENCRYPTION_CONFIG,
  PSYCHOLOGY_ENCRYPTION_CONFIG,
  NOTICE_ENCRYPTION_CONFIG,
  TEACHER_ACTIVITY_ENCRYPTION_CONFIG,
  TASK_OR_EXAM_ENCRYPTION_CONFIG,
  ATTENDANCE_ENCRYPTION_CONFIG,
  PREENROLLMENT_REQUEST_ENCRYPTION_CONFIG,
  MONTHLY_TUITION_ENCRYPTION_CONFIG,
  STUDENT_DISCOUNT_ENCRYPTION_CONFIG,
  STUDENT_EVALUATION_ENCRYPTION_CONFIG,
  ACTIVITY_LOG_ENCRYPTION_CONFIG,
  CAFETERIA_ORDER_ENCRYPTION_CONFIG,
  ACTIVE_SESSION_ENCRYPTION_CONFIG,
} from '../security/modelEncryptionConfigs.js';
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
  INITIAL_CAMPUSES,
  INITIAL_SCHOOL_CYCLES,
  INITIAL_CALENDAR_DAYS,
  INITIAL_GROUP_SCHEDULES,
  INITIAL_MONTHLY_TUITIONS,
  INITIAL_BILLING_CONCEPTS,
  INITIAL_EVALUATION_CONCEPTS,
  INITIAL_STUDENT_EVALUATIONS,
  INITIAL_ACTIVITY_LOGS,
} from '../../src/data/initialData.js';
import { withDBTimeout } from './connection.js';
import { ensureStudentCredentials } from '../../src/utils/studentCredentialsHelper.js';
import { ensureUserCredentials } from '../../src/utils/preenrollmentHelper.js';

export async function seedDatabaseIfEmpty() {
  try {
    const [collegesCount, usersCount] = await Promise.all([
      withDBTimeout(CollegeModel.countDocuments(), 4000, 'CollegeModel.countDocuments', true),
      withDBTimeout(UserModel.countDocuments(), 4000, 'UserModel.countDocuments', true),
    ]);

    if (collegesCount > 0 || usersCount > 0) {
      console.log(
        `[MongoDB Seed] Base de datos activa (${collegesCount} colegios, ${usersCount} usuarios). Omitiendo siembra y modificaciones automáticas al reiniciar.`
      );
      return;
    }

    // Drop legacy unique index on User.correo only when initializing a brand-new database
    try {
      await withDBTimeout(UserModel.collection.dropIndex('correo_1'), 2000, 'dropIndex correo_1', true);
    } catch {
      // Index does not exist or is already non-unique
    }

    console.log('[MongoDB Seed] Base de datos vacía. Sembrando datos iniciales institucionales...');
    await CollegeModel.insertMany(INITIAL_COLLEGES);
    await UserModel.insertMany(INITIAL_USERS);
    await StudentModel.insertMany(INITIAL_STUDENTS);
    await TeacherModel.insertMany(INITIAL_TEACHERS);
    await SubjectModel.insertMany(INITIAL_SUBJECTS);
    await GradeRecordModel.insertMany(INITIAL_GRADES);
    await IncidentModel.insertMany(INITIAL_INCIDENTS);
    await PsychologyModel.insertMany(INITIAL_PSYCHOLOGY);
    await LibraryBookModel.insertMany(INITIAL_LIBRARY);
    await NoticeModel.insertMany(INITIAL_NOTICES);
    await TeacherActivityModel.insertMany(INITIAL_ACTIVITIES);
    await TaskOrExamModel.insertMany(INITIAL_TASKS_EXAMS);
    await AttendanceModel.insertMany(INITIAL_ATTENDANCE);
    await CampusModel.insertMany(INITIAL_CAMPUSES);
    await SchoolCycleModel.insertMany(INITIAL_SCHOOL_CYCLES);
    await CalendarDayModel.insertMany(INITIAL_CALENDAR_DAYS);
    await GroupScheduleModel.insertMany(INITIAL_GROUP_SCHEDULES);
    await MonthlyTuitionModel.insertMany(INITIAL_MONTHLY_TUITIONS);
    await BillingConceptModel.insertMany(INITIAL_BILLING_CONCEPTS);
    await EvaluationConceptModel.insertMany(INITIAL_EVALUATION_CONCEPTS);
    await StudentEvaluationModel.insertMany(INITIAL_STUDENT_EVALUATIONS);
    await ActivityLogModel.insertMany(INITIAL_ACTIVITY_LOGS);
    console.log('[MongoDB Seed] ¡Siembra de datos iniciales completada exitosamente!');

    // Encrypt freshly seeded initial documents if DATA_ENCRYPTION_KEY is active
    if (isDataEncryptionEnabled()) {
      await encryptExistingDatabaseRecords();
    }

    // 2. Backfill ONLY missing credentials for Users (strictly non-destructive: never overwrite existing non-empty logins/passwords)
    const initialUserMap = new Map(INITIAL_USERS.map((iu) => [iu.id, iu]));
    const allUsers = await withDBTimeout(
      UserModel.find({}).select('-avatar').lean(),
      8000,
      'seed UserModel.find',
      true
    );
    const userBulkOps: any[] = [];
    for (const u of allUsers) {
      // Never overwrite credentials if any key field could not be decrypted
      if (isEncryptedString(u.usuarioLogin) || isEncryptedString(u.password) || isEncryptedString(u.nombre)) {
        continue;
      }
      const existingLogin = String(u.usuarioLogin || '').trim();
      const existingPassword = String(u.password || '').trim();
      if (existingLogin && existingPassword) {
        continue;
      }

      const seedUser = initialUserMap.get(u.id);
      const ensured = ensureUserCredentials(
        {
          id: u.id,
          nombre: u.nombre,
          usuarioLogin: existingLogin || undefined,
          password: existingPassword || undefined,
        },
        seedUser
      );

      const patch: Record<string, string> = {};
      if (!existingLogin && ensured.usuarioLogin) patch.usuarioLogin = ensured.usuarioLogin;
      if (!existingPassword && ensured.password) patch.password = ensured.password;

      if (Object.keys(patch).length > 0) {
        userBulkOps.push({
          updateOne: {
            filter: { id: u.id },
            update: { $set: patch },
          },
        });
      }
    }
    if (userBulkOps.length > 0) {
      await UserModel.bulkWrite(encryptBulkWriteOps(userBulkOps, USER_ENCRYPTION_CONFIG), { ordered: false });
    }

    // 3. Backfill ONLY missing student credentials & missing linked student User accounts (strictly non-destructive)
    const allStudents = await withDBTimeout(
      StudentModel.find({}).select('-foto').lean(),
      8000,
      'seed StudentModel.find',
      true
    );
    const existingStudentUsersByEstId = new Map<string, any>();
    const existingStudentUsersByLogin = new Map<string, any>();
    for (const u of allUsers) {
      if ((u as any).estudianteId) existingStudentUsersByEstId.set(String((u as any).estudianteId), u);
      if (u.usuarioLogin && !isEncryptedString(u.usuarioLogin)) {
        existingStudentUsersByLogin.set(String(u.usuarioLogin).toLowerCase(), u);
      }
    }

    const studentBulkOps: any[] = [];
    const studentUserBulkOps: any[] = [];

    for (const st of allStudents) {
      if (
        isEncryptedString(st.usuarioLogin) ||
        isEncryptedString(st.password) ||
        isEncryptedString(st.nombre)
      ) {
        continue;
      }

      const existingStLogin = String(st.usuarioLogin || '').trim();
      const existingStPassword = String(st.password || '').trim();
      let resolvedLogin = existingStLogin;
      let resolvedPassword = existingStPassword;

      if (!existingStLogin || !existingStPassword) {
        const ensured = ensureStudentCredentials({
          id: st.id,
          nombre: st.nombre,
          apellidos: st.apellidos,
          matricula: st.matricula,
          usuarioLogin: existingStLogin || undefined,
          password: existingStPassword || undefined,
        });
        const stPatch: Record<string, string> = {};
        if (!existingStLogin && ensured.usuarioLogin) {
          resolvedLogin = ensured.usuarioLogin;
          stPatch.usuarioLogin = ensured.usuarioLogin;
        }
        if (!existingStPassword && ensured.password) {
          resolvedPassword = ensured.password;
          stPatch.password = ensured.password;
        }
        if (Object.keys(stPatch).length > 0) {
          studentBulkOps.push({
            updateOne: {
              filter: { id: st.id },
              update: { $set: stPatch },
            },
          });
        }
      }

      const existingStudentUser =
        existingStudentUsersByEstId.get(String(st.id)) ||
        (resolvedLogin ? existingStudentUsersByLogin.get(resolvedLogin.toLowerCase()) : undefined);

      if (!existingStudentUser) {
        if (resolvedLogin && resolvedPassword) {
          studentUserBulkOps.push({
            updateOne: {
              filter: { id: `usr-alumno-${st.id}` },
              update: {
                $setOnInsert: {
                  id: `usr-alumno-${st.id}`,
                  nombre: `${st.nombre} ${st.apellidos}`.trim(),
                  correo: `${resolvedLogin}@alumno.mycollege.edu.mx`,
                  usuarioLogin: resolvedLogin,
                  password: resolvedPassword,
                  rol: 'alumno',
                  colegioId: st.colegioId,
                  cargo: `Alumno (${st.grado} "${st.grupo}")`,
                  avatar: st.foto || '',
                  activo: st.estatus !== 'baja',
                  creadoEn: new Date().toISOString().split('T')[0],
                  estudianteId: st.id,
                },
              },
              upsert: true,
            },
          });
        }
      } else if (
        !isEncryptedString(existingStudentUser.usuarioLogin) &&
        !isEncryptedString(existingStudentUser.password)
      ) {
        const userPatch: Record<string, any> = {};
        if (!String(existingStudentUser.usuarioLogin || '').trim() && resolvedLogin) {
          userPatch.usuarioLogin = resolvedLogin;
        }
        if (!String(existingStudentUser.password || '').trim() && resolvedPassword) {
          userPatch.password = resolvedPassword;
        }
        if (!existingStudentUser.estudianteId) {
          userPatch.estudianteId = st.id;
        }
        if (Object.keys(userPatch).length > 0) {
          studentUserBulkOps.push({
            updateOne: {
              filter: { id: existingStudentUser.id },
              update: { $set: userPatch },
            },
          });
        }
      }
    }

    if (studentBulkOps.length > 0) {
      await StudentModel.bulkWrite(encryptBulkWriteOps(studentBulkOps, STUDENT_ENCRYPTION_CONFIG), {
        ordered: false,
      });
    }
    if (studentUserBulkOps.length > 0) {
      await UserModel.bulkWrite(encryptBulkWriteOps(studentUserBulkOps, USER_ENCRYPTION_CONFIG), {
        ordered: false,
      });
    }
  } catch (error: any) {
    console.warn('[MongoDB Seed] Aviso durante la sincronización inicial de datos:', error.message || error);
  }
}

async function encryptExistingDatabaseRecords() {
  const targets: Array<{ name: string; model: any; config: EncryptedModelConfig }> = [
    { name: 'College', model: CollegeModel, config: COLLEGE_ENCRYPTION_CONFIG },
    { name: 'User', model: UserModel, config: USER_ENCRYPTION_CONFIG },
    { name: 'Student', model: StudentModel, config: STUDENT_ENCRYPTION_CONFIG },
    { name: 'Teacher', model: TeacherModel, config: TEACHER_ENCRYPTION_CONFIG },
    { name: 'GradeRecord', model: GradeRecordModel, config: GRADE_RECORD_ENCRYPTION_CONFIG },
    { name: 'Incident', model: IncidentModel, config: INCIDENT_ENCRYPTION_CONFIG },
    { name: 'Psychology', model: PsychologyModel, config: PSYCHOLOGY_ENCRYPTION_CONFIG },
    { name: 'Notice', model: NoticeModel, config: NOTICE_ENCRYPTION_CONFIG },
    { name: 'TeacherActivity', model: TeacherActivityModel, config: TEACHER_ACTIVITY_ENCRYPTION_CONFIG },
    { name: 'TaskOrExam', model: TaskOrExamModel, config: TASK_OR_EXAM_ENCRYPTION_CONFIG },
    { name: 'Attendance', model: AttendanceModel, config: ATTENDANCE_ENCRYPTION_CONFIG },
    { name: 'PreenrollmentRequest', model: PreenrollmentRequestModel, config: PREENROLLMENT_REQUEST_ENCRYPTION_CONFIG },
    { name: 'MonthlyTuition', model: MonthlyTuitionModel, config: MONTHLY_TUITION_ENCRYPTION_CONFIG },
    { name: 'StudentDiscount', model: StudentDiscountModel, config: STUDENT_DISCOUNT_ENCRYPTION_CONFIG },
    { name: 'StudentEvaluation', model: StudentEvaluationModel, config: STUDENT_EVALUATION_ENCRYPTION_CONFIG },
    { name: 'ActivityLog', model: ActivityLogModel, config: ACTIVITY_LOG_ENCRYPTION_CONFIG },
    { name: 'CafeteriaOrder', model: CafeteriaOrderModel, config: CAFETERIA_ORDER_ENCRYPTION_CONFIG },
    { name: 'ActiveSession', model: ActiveSessionModel, config: ACTIVE_SESSION_ENCRYPTION_CONFIG },
  ];

  let totalMigrated = 0;

  for (const { name, model, config } of targets) {
    try {
      const topKeys = new Set<string>();
      for (const f of config.stringFields || []) topKeys.add(f.split('.')[0]);
      for (const f of config.stringArrayFields || []) topKeys.add(f.split('.')[0]);
      for (const f of config.mixedFields || []) topKeys.add(f.split('.')[0]);
      for (const b of config.blindIndexes || []) {
        topKeys.add(b.sourceField.split('.')[0]);
        topKeys.add(b.hashField);
      }

      const projection: Record<string, 1> = { _id: 1 };
      for (const k of topKeys) {
        projection[k] = 1;
      }

      const rawDocs = await withDBTimeout(
        model.collection.find({}, { projection }).toArray(),
        8000,
        `encryptExisting:${name}`,
        true
      );

      const bulkOps: any[] = [];
      for (const rawDoc of rawDocs) {
        if (!documentNeedsEncryption(rawDoc, config)) continue;

        const subset: Record<string, any> = {};
        for (const k of topKeys) {
          if (k in rawDoc && rawDoc[k] !== undefined) {
            subset[k] = JSON.parse(JSON.stringify(rawDoc[k]));
          }
        }

        // Normalize via decrypt -> encrypt so blind indexes are computed even if a field was encrypted earlier
        decryptPlainObject(subset, config);
        encryptPlainObject(subset, config);

        if (Object.keys(subset).length > 0) {
          bulkOps.push({
            updateOne: {
              filter: { _id: rawDoc._id },
              update: { $set: subset },
            },
          });
        }
      }

      if (bulkOps.length > 0) {
        await withDBTimeout(
          model.collection.bulkWrite(bulkOps, { ordered: false }),
          8000,
          `encryptExistingBulk:${name}`,
          true
        );
        totalMigrated += bulkOps.length;
      }
    } catch (err: any) {
      console.warn(`[MongoDB Encryption] Aviso al cifrar registros existentes de ${name}:`, err?.message || err);
    }
  }

  if (totalMigrated > 0) {
    console.log(`[MongoDB Encryption] ${totalMigrated} documentos existentes cifrados automáticamente en AES-256-GCM.`);
  }
}
