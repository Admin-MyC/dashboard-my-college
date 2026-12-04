import type { EncryptedModelConfig } from './dataEncryption.js';

export const COLLEGE_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['telefono', 'correo', 'direccion', 'director', 'claveBajaCodigo'],
  mixedFields: ['datosFiscales'],
};

export const USER_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: [
    'nombre',
    'correo',
    'usuarioLogin',
    'password',
    'telefono',
    'parentesco',
    'segundoTutor.nombre',
    'segundoTutor.correo',
    'segundoTutor.telefono',
    'segundoTutor.parentesco',
  ],
  stringArrayFields: ['curpsAsociadas'],
  mixedFields: ['datosFiscales'],
  blindIndexes: [
    { sourceField: 'usuarioLogin', hashField: 'usuarioLoginHash' },
    { sourceField: 'correo', hashField: 'correoHash' },
    { sourceField: 'nombre', hashField: 'nombreHash' },
  ],
};

export const STUDENT_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: [
    'matricula',
    'curp',
    'nombre',
    'apellidos',
    'tutorNombre',
    'tutorTelefono',
    'tutorCorreo',
    'segundoTutorNombre',
    'segundoTutorTelefono',
    'fechaNacimiento',
    'usuarioLogin',
    'password',
  ],
  mixedFields: ['promedio'],
  blindIndexes: [
    { sourceField: 'usuarioLogin', hashField: 'usuarioLoginHash' },
    { sourceField: 'matricula', hashField: 'matriculaHash' },
    { sourceField: 'curp', hashField: 'curpHash' },
  ],
};

export const TEACHER_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['nombre', 'correo', 'telefono', 'especialidad'],
  blindIndexes: [{ sourceField: 'nombre', hashField: 'nombreHash' }],
};

export const GRADE_RECORD_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['observaciones'],
  mixedFields: ['periodo1', 'periodo2', 'periodo3', 'promedioFinal', 'periodosPorModalidad'],
};

export const INCIDENT_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['estudianteNombre', 'reportadoPor', 'descripcion', 'acuerdos'],
};

export const PSYCHOLOGY_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['estudianteNombre', 'psicologoNombre', 'motivoConsulta', 'resumenSesion', 'acuerdos'],
};

export const NOTICE_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['titulo', 'contenido', 'estudianteNombre', 'autor'],
  stringArrayFields: [
    'destinatariosPrincipalesNombres',
    'destinatariosPrincipalesCorreos',
    'enCopiaNombres',
    'enCopiaCorreos',
  ],
};

export const TEACHER_ACTIVITY_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['docenteNombre', 'objetivo', 'entregables'],
  mixedFields: ['semanasDetalle'],
};

export const TASK_OR_EXAM_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['docenteNombre', 'instrucciones'],
  mixedFields: ['entregasEvidencias', 'entregasExamenes'],
};

export const ATTENDANCE_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['estudianteNombre', 'matricula', 'docenteNombre', 'registradoPor'],
};

export const PREENROLLMENT_REQUEST_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: [
    'alumnoNombreCompleto',
    'curp',
    'fechaNacimiento',
    'escuelaProcedencia',
    'tutorNombre',
    'tutorCorreo',
    'tutorTelefono',
    'motivoRechazo',
    'folioComprobante',
    'matriculaGenerada',
    'tutorUsuarioGenerado',
    'tutorPasswordTemporal',
  ],
};

export const MONTHLY_TUITION_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['fechaPago', 'metodoPago', 'folioRecibo'],
  mixedFields: ['montoColegiatura'],
};

export const STUDENT_DISCOUNT_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['motivo', 'solicitadoPorNombre', 'autorizadoPorNombre'],
};

export const STUDENT_EVALUATION_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['docenteNombre', 'observaciones'],
  mixedFields: [
    'calificacionExamen',
    'calificacionManual',
    'porcentajeFinalObtenido',
    'calificacionFinalPeriodo',
    'checklistTareas',
    'puntajesConceptos',
    'calificacionesConceptos',
  ],
};

export const ACTIVITY_LOG_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['usuarioNombre', 'usuarioCorreo', 'detalle', 'acceso'],
};

export const CAFETERIA_ORDER_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: [
    'tutorNombre',
    'tutorTelefono',
    'estudianteNombre',
    'estudianteMatricula',
    'entregadoPor',
    'notas',
  ],
};

export const ACTIVE_SESSION_ENCRYPTION_CONFIG: EncryptedModelConfig = {
  stringFields: ['userEmail', 'usuarioLogin', 'userName', 'device', 'ip'],
  blindIndexes: [
    { sourceField: 'userEmail', hashField: 'userEmailHash' },
    { sourceField: 'usuarioLogin', hashField: 'usuarioLoginHash' },
  ],
};
