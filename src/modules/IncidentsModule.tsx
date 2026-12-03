import React, { useState, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import {
  ShieldAlert,
  Plus,
  Search,
  CheckCircle2,
  Clock,
  X,
  AlertTriangle,
  FileText,
  Users,
  User,
  UserCheck,
  Send,
  Calendar,
} from 'lucide-react';
import { IncidentRecord } from '../types';

export const IncidentsModule: React.FC = () => {
  const {
    activeCollege,
    incidents,
    students,
    addIncident,
    updateIncident,
    sendEmailNotification,
    schoolCycles,
    currentUser,
    users,
    teachers,
    subjects,
  } = useApp();

  const [searchQuery, setSearchQuery] = useState('');
  const [isAddOpen, setIsAddOpen] = useState(false);

  // Ciclo Escolar activo y selector
  const collegeCycles = useMemo(() => {
    return (schoolCycles || []).filter((c) => c.colegioId === activeCollege?.id);
  }, [schoolCycles, activeCollege?.id]);

  const activeSchoolCycle = useMemo(() => {
    return collegeCycles.find((c) => c.activo) || collegeCycles[0] || null;
  }, [collegeCycles]);

  const [selectedCycleId, setSelectedCycleId] = useState<string>('');

  React.useEffect(() => {
    if (activeSchoolCycle && !selectedCycleId) {
      setSelectedCycleId(activeSchoolCycle.id);
    }
  }, [activeSchoolCycle, selectedCycleId]);

  const currentEffectiveCycleId = selectedCycleId || activeSchoolCycle?.id || '';

  // Form State
  const [estudianteId, setEstudianteId] = useState('');
  const [tipo, setTipo] = useState<IncidentRecord['tipo']>('Leve');
  const [descripcion, setDescripcion] = useState('');
  const [acuerdos, setAcuerdos] = useState('');
  const [reportadoPor, setReportadoPor] = useState('Personal del Colegio');
  const [destinatarios, setDestinatarios] = useState<string[]>([]);
  const [customDestinatario, setCustomDestinatario] = useState('');

  if (!activeCollege) return null;

  const primaryColor = activeCollege.colores.primario || '#0B2545';
  const goldColor = activeCollege.colores.secundario || '#C59B27';

  const isDocenteRole = currentUser.rol === 'docente';

  // Ficha docente si el usuario activo es docente o tiene perfil docente asociado
  const teacherRecord = useMemo(() => {
    const collegeTeachers = (teachers || []).filter((t) => t.colegioId === activeCollege.id);
    const expectedTchId = currentUser.id.replace(/^usr-/, '');
    const usrLogin = (currentUser.usuarioLogin || '').trim().toLowerCase();
    const normEmail = (currentUser.correo || '').trim().toLowerCase();
    const normName = (currentUser.nombre || '').trim().toLowerCase();

    const byId = collegeTeachers.find(
      (t) => t.id === currentUser.id || t.id === expectedTchId
    );
    if (byId) return byId;

    if (normName) {
      const byName = collegeTeachers.find(
        (t) => (t.nombre || '').trim().toLowerCase() === normName
      );
      if (byName) return byName;
    }

    if (usrLogin) {
      const byLogin = collegeTeachers.find((t) => {
        const generatedFromTch = (t.nombre || '')
          .trim()
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        const parts = generatedFromTch.split(/\s+/).filter(Boolean);
        const candidatePrefix =
          parts.length >= 2 ? `${parts[0][0]}${parts[1]}` : parts[0] || '';
        return Boolean(candidatePrefix && usrLogin.startsWith(candidatePrefix));
      });
      if (byLogin) return byLogin;
    }

    if (normEmail) {
      const emailMatches = collegeTeachers.filter(
        (t) => (t.correo || '').trim().toLowerCase() === normEmail
      );
      if (emailMatches.length >= 1) return emailMatches[0];
    }

    return null;
  }, [teachers, activeCollege.id, currentUser]);

  // Lista de grupos asignados al docente (desde ficha docente, materias y usuario)
  const teacherAssignedGroups = useMemo(() => {
    if (!isDocenteRole && !teacherRecord) return null;

    const groupSet = new Set<string>();

    if (teacherRecord) {
      if (Array.isArray(teacherRecord.grupos)) {
        teacherRecord.grupos.forEach((g) => g && groupSet.add(g.trim()));
      }
      if (Array.isArray(teacherRecord.gruposAsignados)) {
        teacherRecord.gruposAsignados.forEach((g) => g && groupSet.add(g.trim()));
      }
      if (teacherRecord.grupoTutorado) {
        groupSet.add(teacherRecord.grupoTutorado.trim());
      }
      if (teacherRecord.tutorGrado && teacherRecord.tutorGrupo) {
        groupSet.add(`${teacherRecord.tutorGrado} ${teacherRecord.tutorGrupo}`.trim());
      }

      // Materias impartidas por este docente
      const tchSubjects = (subjects || []).filter((sub) => {
        if (sub.colegioId !== activeCollege.id) return false;
        if (sub.docenteId && (sub.docenteId === teacherRecord.id || sub.docenteId === currentUser.id)) return true;
        if (sub.docenteNombre && sub.docenteNombre.trim().toLowerCase() === teacherRecord.nombre.trim().toLowerCase()) return true;
        if (Array.isArray(teacherRecord.materias)) {
          return teacherRecord.materias.some(
            (m) => m && m.trim().toLowerCase() === sub.nombre.trim().toLowerCase()
          );
        }
        return false;
      });

      tchSubjects.forEach((sub) => {
        if (sub.grado && sub.grupo) {
          groupSet.add(`${sub.grado} ${sub.grupo}`.trim());
        }
        if (Array.isArray(sub.grupos)) {
          sub.grupos.forEach((g) => {
            if (g) {
              groupSet.add(g.trim());
              if (sub.grado && !g.includes('°')) {
                groupSet.add(`${sub.grado} ${g}`.trim());
              }
            }
          });
        }
      });
    }

    if (Array.isArray(currentUser.gruposAsignados)) {
      currentUser.gruposAsignados.forEach((g) => g && groupSet.add(g.trim()));
    }

    return Array.from(groupSet);
  }, [isDocenteRole, teacherRecord, subjects, activeCollege.id, currentUser]);

  // Niveles educativos relevantes para filtrar coordinadores del nivel del usuario o del alumno
  const userEffectiveLevels = useMemo(() => {
    const levels: string[] = [];
    if (currentUser?.nivelAsignado) levels.push(currentUser.nivelAsignado);
    if (currentUser?.nivelesAsignados && Array.isArray(currentUser.nivelesAsignados)) {
      currentUser.nivelesAsignados.forEach((lvl) => {
        if (lvl && !levels.includes(lvl)) levels.push(lvl);
      });
    }

    // Si el usuario en sesión es docente o tiene ficha docente asociada
    if (isDocenteRole || teacherRecord) {
      if (teacherRecord?.nivel && !levels.includes(teacherRecord.nivel)) {
        levels.push(teacherRecord.nivel);
      }
    }

    // Si aún no se detecta nivel específico, asociar al nivel del alumno seleccionado si existe
    if (levels.length === 0 && estudianteId) {
      const currentStudent = (students || []).find((s) => s.id === estudianteId);
      if (currentStudent?.nivel && !levels.includes(currentStudent.nivel)) {
        levels.push(currentStudent.nivel);
      }
    }

    return levels;
  }, [currentUser, teacherRecord, isDocenteRole, estudianteId, students]);

  // Personal del plantel registrado (dados de alta)
  // Coordinadores: filtrados exclusivamente por el nivel del usuario o multinivel
  const collegeCoordinators = useMemo(() => {
    const allCoords = (users || []).filter(
      (u) => u.colegioId === activeCollege.id && u.rol === 'coordinador' && u.activo !== false
    );

    if (userEffectiveLevels.length > 0) {
      return allCoords.filter((c) => {
        if (c.tipoCoordinacion === 'multinivel') {
          if (c.nivelesAsignados && c.nivelesAsignados.length > 0) {
            return c.nivelesAsignados.some((lvl) => userEffectiveLevels.includes(lvl));
          }
          return true; // Coordinación general
        }
        if (c.nivelAsignado) {
          return userEffectiveLevels.includes(c.nivelAsignado);
        }
        if (c.nivelesAsignados && c.nivelesAsignados.length > 0) {
          return c.nivelesAsignados.some((lvl) => userEffectiveLevels.includes(lvl));
        }
        return true;
      });
    }

    return allCoords;
  }, [users, activeCollege.id, userEffectiveLevels]);

  const collegePrefects = useMemo(
    () => (users || []).filter((u) => u.colegioId === activeCollege.id && u.rol === 'prefecto' && u.activo !== false),
    [users, activeCollege.id]
  );
  const collegeDirectors = useMemo(
    () => (users || []).filter((u) => u.colegioId === activeCollege.id && u.rol === 'directivo' && u.activo !== false),
    [users, activeCollege.id]
  );
  const collegeAdmins = useMemo(
    () =>
      (users || []).filter(
        (u) =>
          u.colegioId === activeCollege.id &&
          (u.rol === 'administrador' || u.rol === 'control_escolar') &&
          u.activo !== false
      ),
    [users, activeCollege.id]
  );
  const collegePsychologists = useMemo(
    () => (users || []).filter((u) => u.colegioId === activeCollege.id && u.rol === 'psicologo' && u.activo !== false),
    [users, activeCollege.id]
  );
  const collegeTeachersList = useMemo(
    () =>
      (teachers || []).filter(
        (t) => t.colegioId === activeCollege.id && (t.estatus ? t.estatus === 'activo' : true)
      ),
    [teachers, activeCollege.id]
  );

  const collegeStudents = useMemo(
    () => (students || []).filter((s) => s.colegioId === activeCollege.id && s.estatus !== 'baja'),
    [students, activeCollege.id]
  );

  // Alumnos disponibles para levantar incidencias
  // SI EL USUARIO ES DOCENTE: Solo aparecen los alumnos de los grupos asignados a ese docente
  const availableStudentsForIncident = useMemo(() => {
    if (isDocenteRole || teacherRecord) {
      if (!teacherAssignedGroups || teacherAssignedGroups.length === 0) {
        return collegeStudents.filter(
          (s) =>
            (teacherRecord && (s.docenteId === teacherRecord.id || s.docenteNombre === teacherRecord.nombre)) ||
            (s.docenteId === currentUser.id || s.docenteNombre === currentUser.nombre)
        );
      }

      const normalize = (str: string) =>
        str
          .toLowerCase()
          .replace(/["'°\-_]/g, '')
          .replace(/\s+/g, ' ')
          .trim();

      const normalizedAssigned = teacherAssignedGroups.map((g) => normalize(g));

      return collegeStudents.filter((st) => {
        if (
          teacherRecord &&
          (st.docenteId === teacherRecord.id || st.docenteNombre === teacherRecord.nombre)
        ) {
          return true;
        }

        const sGrado = (st.grado || '').trim();
        const sGrupo = (st.grupo || '').trim();
        const sNivel = (st.nivel || '').trim();
        const cleanGrado = sGrado.replace('°', '').trim();

        const candidateKeys = [
          normalize(`${sGrado} ${sGrupo}`),
          normalize(`${cleanGrado} ${sGrupo}`),
          normalize(`${sGrado}${sGrupo}`),
          normalize(`${cleanGrado}${sGrupo}`),
          normalize(`${sNivel} ${sGrado} ${sGrupo}`),
          normalize(`${sNivel} ${cleanGrado} ${sGrupo}`),
        ];

        return normalizedAssigned.some((assigned) => {
          if (candidateKeys.includes(assigned)) return true;

          const parts = assigned.split(/\s+/);
          if (parts.length >= 2) {
            const lastPart = parts[parts.length - 1];
            const gradePart = parts[parts.length - 2];
            if (
              (gradePart === normalize(sGrado) || gradePart === normalize(cleanGrado)) &&
              lastPart === normalize(sGrupo)
            ) {
              return true;
            }
          }

          if (
            assigned === normalize(sGrupo) &&
            teacherRecord?.nivel &&
            normalize(teacherRecord.nivel) === normalize(sNivel)
          ) {
            return true;
          }

          return false;
        });
      });
    }

    if (currentUser.rol === 'coordinador' && userEffectiveLevels.length > 0) {
      return collegeStudents.filter((st) => st.nivel && userEffectiveLevels.includes(st.nivel));
    }

    return collegeStudents;
  }, [
    collegeStudents,
    isDocenteRole,
    teacherRecord,
    teacherAssignedGroups,
    currentUser,
    userEffectiveLevels,
  ]);

  const collegeIncidents = incidents.filter((i) => {
    if (i.colegioId !== activeCollege.id) return false;
    if (currentEffectiveCycleId) {
      if (i.cicloId && i.cicloId !== currentEffectiveCycleId) return false;
      if (!i.cicloId) {
        const oldestCycle = collegeCycles[collegeCycles.length - 1];
        if (oldestCycle && oldestCycle.id !== currentEffectiveCycleId) return false;
      }
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchName = (i.estudianteNombre || '').toLowerCase().includes(q);
      const matchDesc = (i.descripcion || '').toLowerCase().includes(q);
      const matchRep = (i.reportadoPor || '').toLowerCase().includes(q);
      const matchDest = (i.destinatarios || []).some((d) => d.toLowerCase().includes(q));
      if (!matchName && !matchDesc && !matchRep && !matchDest) return false;
    }
    return true;
  });

  // Abrir modal configurando automáticamente el usuario en sesión como quien levanta el reporte
  const openAddModal = () => {
    // Reportado por: nombre del usuario activo con su cargo o rol
    const currentReporterName = currentUser?.nombre
      ? `${currentUser.nombre}${
          currentUser.cargo
            ? ` (${currentUser.cargo})`
            : currentUser.rol
            ? ` (${currentUser.rol.charAt(0).toUpperCase() + currentUser.rol.slice(1).replace('_', ' ')})`
            : ''
        }`
      : 'Personal del Colegio';
    setReportadoPor(currentReporterName);

    // Sugerir destinatarios reales del colegio únicamente si están dados de alta
    const initialRecipients: string[] = [];
    if (collegeCoordinators.length > 0) {
      initialRecipients.push(
        `${collegeCoordinators[0].nombre} (Coordinador${collegeCoordinators[0].nivelAsignado ? ` ${collegeCoordinators[0].nivelAsignado}` : ''})`
      );
    }
    if (collegePrefects.length > 0) {
      initialRecipients.push(`${collegePrefects[0].nombre} (Prefecto)`);
    } else if (collegeDirectors.length > 0 && initialRecipients.length === 0) {
      initialRecipients.push(`${collegeDirectors[0].nombre} (Dirección)`);
    }

    setDestinatarios(initialRecipients);
    setCustomDestinatario('');
    setDescripcion('');
    setAcuerdos('');
    setTipo('Leve');
    if (availableStudentsForIncident.length > 0) {
      setEstudianteId(availableStudentsForIncident[0].id);
    } else {
      setEstudianteId('');
    }
    setIsAddOpen(true);
  };

  const handleAddDestinatario = (nameOrRole: string) => {
    const trimmed = nameOrRole.trim();
    if (!trimmed) return;
    if (!destinatarios.includes(trimmed)) {
      setDestinatarios((prev) => [...prev, trimmed]);
    }
  };

  const handleRemoveDestinatario = (indexToRemove: number) => {
    setDestinatarios((prev) => prev.filter((_, idx) => idx !== indexToRemove));
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const st =
      availableStudentsForIncident.find((s) => s.id === estudianteId) ||
      collegeStudents.find((s) => s.id === estudianteId) ||
      availableStudentsForIncident[0];
    if (!st) return;

    addIncident({
      colegioId: activeCollege.id,
      cicloId: currentEffectiveCycleId || undefined,
      estudianteId: st.id,
      estudianteNombre: `${st.nombre} ${st.apellidos}`,
      gradoGrupo: `${st.grado} ${st.grupo}`,
      reportadoPor: reportadoPor.trim() || 'Prefectura General',
      destinatarios: destinatarios.length > 0 ? destinatarios : ['Coordinación y Prefectura'],
      tipo,
      descripcion,
      acuerdos: acuerdos || 'Notificado al tutor y registrado en bitácora.',
      fecha: new Date().toISOString().split('T')[0],
      estatus: tipo === 'Reconocimiento' ? 'Resuelto' : 'En seguimiento',
    });

    // Despachar notificación automática oficial por correo electrónico a los roles involucrados
    const rolesTarget =
      tipo === 'Citatorio Tutor'
        ? ['directivo', 'prefecto', 'coordinador', 'psicologo']
        : tipo === 'Grave'
        ? ['directivo', 'prefecto', 'coordinador']
        : ['prefecto', 'coordinador', 'docente'];

    const destinatariosNotif = [
      st.tutorCorreo || 'tutor@familia.com',
      'prefectura@mycollege.edu.mx',
      'coordinacion@mycollege.edu.mx',
      'direccion@mycollege.edu.mx',
    ];

    sendEmailNotification({
      colegioId: activeCollege.id,
      colegioNombre: activeCollege.nombre,
      destinatarios: destinatariosNotif,
      rolesDestino: rolesTarget,
      asunto: `[Incidencia ${tipo}] Reporte de conducta: ${st.nombre} ${st.apellidos} (${st.grado} ${st.grupo})`,
      cuerpo: `Se ha registrado una incidencia disciplinaria en ${activeCollege.nombre}:\n\nAlumno: ${st.nombre} ${st.apellidos} (${st.grado} ${st.grupo})\nTipo: ${tipo}\nReportado por: ${reportadoPor}\nDestinatarios / Notificar a: ${destinatarios.length > 0 ? destinatarios.join(', ') : 'Coordinación y Prefectura'}\nDescripción: ${descripcion}\nAcuerdos: ${acuerdos || 'En seguimiento'}`,
      categoria: 'incidencia',
      prioridad: tipo === 'Grave' || tipo === 'Citatorio Tutor' ? 'alta' : 'normal',
    });

    setDescripcion('');
    setAcuerdos('');
    setIsAddOpen(false);
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div
        className="rounded-2xl p-5 sm:p-6 text-white shadow-md transition-colors"
        style={{
          background: `linear-gradient(135deg, ${primaryColor} 0%, ${primaryColor}dd 100%)`,
          borderBottom: `4px solid ${goldColor}`,
        }}
      >
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider shadow-2xs"
              style={{ backgroundColor: goldColor, color: primaryColor }}
            >
              Seguimiento Conductual y Prefectura
            </span>
            {activeSchoolCycle && (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-200 border border-emerald-400/30">
                {activeSchoolCycle.nombre} {activeSchoolCycle.activo ? '★ (Activo)' : ''}
              </span>
            )}
          </div>
          <h2 className="font-display font-bold text-xl md:text-2xl text-white flex items-center gap-2">
            <ShieldAlert className="w-6 h-6" style={{ color: goldColor }} />
            Incidencias Disciplinarias y Prefectura
          </h2>
          <p className="text-xs md:text-sm text-slate-200">
            {activeCollege.nombre} · Bitácora de conducta, citatorios a tutores y reconocimientos al mérito
          </p>
        </div>
      </div>

      {/* Action and Cycle Bar below Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {collegeCycles.length > 0 ? (
          <div className="flex items-center gap-2 bg-white px-3.5 py-2 rounded-xl border border-slate-200 shadow-2xs">
            <Calendar className="w-4 h-4 text-amber-500" />
            <div className="text-left">
              <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                Ciclo Escolar:
              </label>
              <select
                value={selectedCycleId || activeSchoolCycle?.id || ''}
                onChange={(e) => setSelectedCycleId(e.target.value)}
                className="bg-transparent text-xs font-bold text-slate-800 focus:outline-none cursor-pointer pr-1"
              >
                {collegeCycles.map((c) => (
                  <option key={c.id} value={c.id} className="text-slate-900 bg-white">
                    {c.nombre} {c.activo ? '★ (Activo)' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ) : (
          <div />
        )}

        <button
          onClick={openAddModal}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-xs md:text-sm shadow-sm transition-all active:scale-98 cursor-pointer shrink-0"
          style={{ backgroundColor: goldColor, color: primaryColor }}
        >
          <Plus className="w-4 h-4 stroke-[3]" />
          <span>Levantar Incidencia</span>
        </button>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Buscar por alumno, personal notificado o reporte..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2 text-xs md:text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-amber-500"
          />
        </div>

        <div className="flex items-center gap-2 text-xs text-slate-600">
          <span className="font-semibold text-slate-700">Total registros:</span>
          <span className="font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-800">
            {collegeIncidents.length}
          </span>
        </div>
      </div>

      {/* Incidents List */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="divide-y divide-slate-100">
          {collegeIncidents.length > 0 ? (
            collegeIncidents.map((inc) => (
              <div key={inc.id} className="p-5 hover:bg-slate-50 transition-colors space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${
                          inc.tipo === 'Reconocimiento'
                            ? 'bg-emerald-100 text-emerald-800'
                            : inc.tipo === 'Citatorio Tutor'
                            ? 'bg-rose-100 text-rose-800'
                            : inc.tipo === 'Grave'
                            ? 'bg-red-100 text-red-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {inc.tipo}
                      </span>
                      <span className="font-bold text-slate-900 text-sm">
                        {inc.estudianteNombre} ({inc.gradoGrupo})
                      </span>
                    </div>

                    {/* Reportado por y Destinatarios */}
                    <div className="flex flex-col gap-1 text-xs text-slate-600 pt-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-slate-400">{inc.fecha}</span>
                        <span className="text-slate-300">·</span>
                        <span className="inline-flex items-center gap-1 text-slate-700">
                          <User className="w-3.5 h-3.5 text-slate-400" />
                          <span>Reportado por:</span>
                          <strong className="text-slate-900 font-semibold">{inc.reportadoPor}</strong>
                        </span>
                      </div>

                      {/* A quién le llegó el reporte / Destinatarios */}
                      {inc.destinatarios && inc.destinatarios.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                            <Send className="w-3.5 h-3.5 text-amber-600" />
                            <span>Notificado a:</span>
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {inc.destinatarios.map((dest, dIdx) => (
                              <span
                                key={dIdx}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-50 text-amber-900 border border-amber-200 shadow-2xs"
                              >
                                <UserCheck className="w-3 h-3 text-amber-600 shrink-0" />
                                <span>{dest}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
                    <button
                      onClick={() =>
                        updateIncident(inc.id, {
                          estatus: inc.estatus === 'Resuelto' ? 'En seguimiento' : 'Resuelto',
                        })
                      }
                      className={`font-bold px-3 py-1 rounded-lg text-xs cursor-pointer transition-colors ${
                        inc.estatus === 'Resuelto'
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                          : 'bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100'
                      }`}
                    >
                      {inc.estatus === 'Resuelto' ? '✓ Resuelto' : '⏳ En seguimiento'}
                    </button>
                  </div>
                </div>

                <p className="text-xs md:text-sm text-slate-700 bg-slate-50/70 p-3 rounded-lg border border-slate-100 leading-relaxed">
                  {inc.descripcion}
                </p>

                {inc.acuerdos && (
                  <div className="text-xs text-slate-600 bg-white p-2.5 rounded-lg border border-slate-200 flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    <div>
                      <strong className="text-slate-800">Resolución / Acuerdos:</strong>{' '}
                      <span>{inc.acuerdos}</span>
                    </div>
                  </div>
                )}
              </div>
            ))
          ) : (
            <div className="p-8 text-center text-slate-400 italic text-sm">
              No hay incidencias registradas en este plantel.
            </div>
          )}
        </div>
      </div>

      {/* Add Modal */}
      {isAddOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in overflow-y-auto">
          <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden border my-6 max-h-[92vh] flex flex-col">
            <div className="p-4 border-b flex items-center justify-between bg-slate-50 shrink-0">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-amber-600" />
                <h3 className="font-bold text-sm text-slate-900">Registrar Incidencia</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsAddOpen(false)}
                className="p-1 rounded-lg hover:bg-slate-200 text-slate-400 hover:text-slate-700 cursor-pointer transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="p-5 space-y-3.5 text-xs md:text-sm overflow-y-auto flex-1">
              {/* Alumno */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-semibold text-slate-800">Alumno</label>
                  {(isDocenteRole || teacherRecord) && (
                    <span className="text-[11px] text-amber-800 font-medium bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                      Grupos asignados:{' '}
                      <strong>
                        {teacherAssignedGroups && teacherAssignedGroups.length > 0
                          ? teacherAssignedGroups.join(', ')
                          : 'Sin grupos asignados'}
                      </strong>
                    </span>
                  )}
                </div>
                <select
                  value={estudianteId}
                  onChange={(e) => setEstudianteId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs md:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 cursor-pointer"
                  required
                >
                  <option value="">Selecciona alumno...</option>
                  {availableStudentsForIncident.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.nombre} {s.apellidos} ({s.grado} {s.grupo})
                    </option>
                  ))}
                </select>
                {availableStudentsForIncident.length === 0 && (
                  <p className="text-xs text-rose-600 mt-1">
                    No hay alumnos registrados en tus grupos asignados.
                  </p>
                )}
              </div>

              {/* Tipo de Registro y Reportado Por */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold text-slate-800 block mb-1">Tipo de Registro</label>
                  <select
                    value={tipo}
                    onChange={(e) => setTipo(e.target.value as any)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs md:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 cursor-pointer"
                  >
                    <option value="Leve">Falta Leve</option>
                    <option value="Grave">Falta Grave</option>
                    <option value="Citatorio Tutor">Citatorio a Tutor</option>
                    <option value="Reconocimiento">Reconocimiento al Mérito</option>
                  </select>
                </div>

                <div>
                  <label className="font-semibold text-slate-800 block mb-1">
                    Reportado Por
                  </label>
                  <input
                    type="text"
                    value={reportadoPor}
                    onChange={(e) => setReportadoPor(e.target.value)}
                    placeholder="Usuario que levanta el reporte..."
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs md:text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 bg-amber-50/30"
                    required
                  />
                  {currentUser && (
                    <span className="text-[10px] text-slate-500 block mt-0.5">
                      Usuario activo: <strong>{currentUser.nombre}</strong>
                    </span>
                  )}
                </div>
              </div>

              {/* Abajo de esto: Nombre del coordinador, prefecto (dos o más) o a quien le llegará el reporte */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                  <label className="font-bold text-slate-900 flex items-center gap-1.5 text-xs">
                    <Users className="w-4 h-4 text-amber-600" />
                    <span>A quién le llegará el reporte / Notificar a:</span>
                  </label>
                  <span className="text-[11px] text-slate-500">
                    Coordinador, Prefecto u otro personal
                  </span>
                </div>

                {/* Destinatarios agregados como etiquetas */}
                {destinatarios.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 p-2 bg-white rounded-lg border border-slate-200 min-h-[38px] items-center">
                    {destinatarios.map((dest, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-amber-50 text-amber-900 border border-amber-300 shadow-2xs animate-in fade-in"
                      >
                        <UserCheck className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                        <span>{dest}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveDestinatario(idx)}
                          className="text-slate-400 hover:text-rose-600 cursor-pointer ml-1"
                          title="Quitar"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="p-2.5 bg-amber-50/70 border border-dashed border-amber-300 rounded-lg text-xs text-amber-800 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>Agrega al coordinador o prefecto que recibirá el reporte.</span>
                  </div>
                )}

                {/* Selector rápido de personal del colegio */}
                <div className="space-y-2">
                  <select
                    value=""
                    onChange={(e) => {
                      if (e.target.value) {
                        handleAddDestinatario(e.target.value);
                        e.target.value = '';
                      }
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs text-slate-700 focus:outline-none focus:ring-2 focus:ring-amber-500 cursor-pointer font-medium"
                  >
                    <option value="">+ Seleccionar del personal del colegio...</option>

                    {/* Coordinadores asignados al nivel del usuario / alumno */}
                    {collegeCoordinators.length > 0 && (
                      <optgroup label={`Coordinadores${userEffectiveLevels.length > 0 ? ` (Nivel ${userEffectiveLevels.join(', ')})` : ''}`}>
                        {collegeCoordinators.map((c) => (
                          <option
                            key={c.id}
                            value={`${c.nombre} (Coordinador${c.nivelAsignado ? ` ${c.nivelAsignado}` : ''})`}
                          >
                            {c.nombre} - Coordinador {c.nivelAsignado ? `(${c.nivelAsignado})` : ''}
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {/* Prefectura - Solo si hay prefectos registrados */}
                    {collegePrefects.length > 0 && (
                      <optgroup label="Prefectura">
                        {collegePrefects.map((p) => (
                          <option key={p.id} value={`${p.nombre} (Prefecto)`}>
                            {p.nombre} - Prefecto
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {/* Dirección - Solo si hay directivos registrados */}
                    {collegeDirectors.length > 0 && (
                      <optgroup label="Dirección Escolar">
                        {collegeDirectors.map((d) => (
                          <option key={d.id} value={`${d.nombre} (Dirección)`}>
                            {d.nombre} - Dirección
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {/* Administración y Control Escolar - Solo si hay administradores registrados */}
                    {collegeAdmins.length > 0 && (
                      <optgroup label="Administración y Control Escolar">
                        {collegeAdmins.map((adm) => (
                          <option
                            key={adm.id}
                            value={`${adm.nombre} (${adm.rol === 'control_escolar' ? 'Control Escolar' : 'Administrador'})`}
                          >
                            {adm.nombre} - {adm.rol === 'control_escolar' ? 'Control Escolar' : 'Administrador'}
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {/* Psicología - Solo si hay psicólogos registrados */}
                    {collegePsychologists.length > 0 && (
                      <optgroup label="Gabinete Psicopedagógico">
                        {collegePsychologists.map((ps) => (
                          <option key={ps.id} value={`${ps.nombre} (Psicología)`}>
                            {ps.nombre} - Psicólogo/a
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {/* Docentes - Solo si hay docentes registrados */}
                    {collegeTeachersList.length > 0 && (
                      <optgroup label="Docentes del Plantel">
                        {collegeTeachersList.map((t) => (
                          <option key={t.id} value={`${t.nombre} (Docente)`}>
                            {t.nombre} {t.especialidad ? `(${t.especialidad})` : ''}
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {!collegeCoordinators.length &&
                      !collegePrefects.length &&
                      !collegeDirectors.length &&
                      !collegeAdmins.length &&
                      !collegePsychologists.length &&
                      !collegeTeachersList.length && (
                        <option value="" disabled>
                          No hay personal adicional registrado en el colegio
                        </option>
                      )}
                  </select>

                  {/* Campo de texto libre para agregar dos o más personas o cargos personalizados */}
                  <div className="flex gap-2">
                    <input
                      type="text"
                      placeholder="O escribe nombre/cargo (ej. Lic. Méndez - Prefecto Matutino)"
                      value={customDestinatario}
                      onChange={(e) => setCustomDestinatario(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (customDestinatario.trim()) {
                            handleAddDestinatario(customDestinatario.trim());
                            setCustomDestinatario('');
                          }
                        }
                      }}
                      className="flex-1 px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (customDestinatario.trim()) {
                          handleAddDestinatario(customDestinatario.trim());
                          setCustomDestinatario('');
                        }
                      }}
                      className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors shadow-2xs"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Agregar</span>
                    </button>
                  </div>

                  {/* Atajos de roles comunes - Únicamente para roles dados de alta */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <span className="text-[10px] text-slate-500 font-semibold">Atajos:</span>
                    <button
                      type="button"
                      onClick={() => handleAddDestinatario('Tutor Legal del Alumno')}
                      className="text-[10px] px-2 py-0.5 rounded-full bg-white hover:bg-amber-100 text-slate-700 hover:text-amber-900 border border-slate-200 transition-colors cursor-pointer"
                    >
                      + Tutor Legal
                    </button>
                    {collegeCoordinators.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          handleAddDestinatario(
                            `${collegeCoordinators[0].nombre} (Coordinador${collegeCoordinators[0].nivelAsignado ? ` ${collegeCoordinators[0].nivelAsignado}` : ''})`
                          )
                        }
                        className="text-[10px] px-2 py-0.5 rounded-full bg-white hover:bg-amber-100 text-slate-700 hover:text-amber-900 border border-slate-200 transition-colors cursor-pointer"
                      >
                        + Coordinación ({collegeCoordinators[0].nombre.split(' ')[0]})
                      </button>
                    )}
                    {collegePrefects.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          handleAddDestinatario(`${collegePrefects[0].nombre} (Prefecto)`)
                        }
                        className="text-[10px] px-2 py-0.5 rounded-full bg-white hover:bg-amber-100 text-slate-700 hover:text-amber-900 border border-slate-200 transition-colors cursor-pointer"
                      >
                        + Prefectura ({collegePrefects[0].nombre.split(' ')[0]})
                      </button>
                    )}
                    {collegeDirectors.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          handleAddDestinatario(`${collegeDirectors[0].nombre} (Dirección)`)
                        }
                        className="text-[10px] px-2 py-0.5 rounded-full bg-white hover:bg-amber-100 text-slate-700 hover:text-amber-900 border border-slate-200 transition-colors cursor-pointer"
                      >
                        + Dirección ({collegeDirectors[0].nombre.split(' ')[0]})
                      </button>
                    )}
                    {collegeAdmins.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          handleAddDestinatario(
                            `${collegeAdmins[0].nombre} (${collegeAdmins[0].rol === 'control_escolar' ? 'Control Escolar' : 'Administrador'})`
                          )
                        }
                        className="text-[10px] px-2 py-0.5 rounded-full bg-white hover:bg-amber-100 text-slate-700 hover:text-amber-900 border border-slate-200 transition-colors cursor-pointer"
                      >
                        + Administración
                      </button>
                    )}
                    {collegePsychologists.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          handleAddDestinatario(`${collegePsychologists[0].nombre} (Psicología)`)
                        }
                        className="text-[10px] px-2 py-0.5 rounded-full bg-white hover:bg-amber-100 text-slate-700 hover:text-amber-900 border border-slate-200 transition-colors cursor-pointer"
                      >
                        + Gabinete Psicología
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Descripción de los Hechos */}
              <div>
                <label className="font-semibold text-slate-800 block mb-1">
                  Descripción de los Hechos
                </label>
                <textarea
                  rows={3}
                  required
                  placeholder="Detalla lo ocurrido..."
                  value={descripcion}
                  onChange={(e) => setDescripcion(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs md:text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              {/* Acuerdos / Compromisos */}
              <div>
                <label className="font-semibold text-slate-800 block mb-1">
                  Acuerdos / Compromisos
                </label>
                <input
                  type="text"
                  placeholder="Ej. Notificación enviada al tutor legal"
                  value={acuerdos}
                  onChange={(e) => setAcuerdos(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs md:text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              {/* Modal Buttons */}
              <div className="pt-3 border-t flex justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsAddOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 rounded-lg cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-bold text-white rounded-lg shadow-sm transition-all cursor-pointer hover:opacity-95"
                  style={{ backgroundColor: primaryColor }}
                >
                  Guardar Incidencia
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
