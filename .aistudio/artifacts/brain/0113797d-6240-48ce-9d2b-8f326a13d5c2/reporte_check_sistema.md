# Reporte Detallado de Check del Sistema — My College

**Fecha de verificación:** 01 de diciembre de 2026  
**Estado general:** Operativo (Compilación, TypeScript, Servidor Express y MongoDB Atlas verificados)

---

## 1. Resultado del Check General del Sistema

### Estado Técnico y Servicios Verificados
* **Compilación Frontend (Vite):** **OK** (`vite build` sin errores).
* **Validación de Tipos (TypeScript):** **OK** (`tsc --noEmit`, 0 errores).
* **Servidor Backend (Express):** **Activo en puerto 3000** (`GET /api/status` → `status: "ok"`).
* **Base de Datos (MongoDB Atlas):** **Conectado** (`mycollege_db`, 4 colegios registrados en estadística de estado).
* **Endpoints Públicos Verificados:**
  * `GET /api/status`: Operativo.
  * `GET /api/colleges/public`: Operativo (devuelve el catálogo público de planteles para formularios públicos).
  * `GET /api/preenrollment-configs`: Operativo (`200 OK`).
* **Arquitectura de Seguridad y Cifrado:**
  * **Contraseñas:** Bcrypt (10 rondas de salt).
  * **Cifrado de Datos e Índices de Búsqueda:** AES-256-GCM + índices ciegos HMAC-SHA256 en 18 colecciones de MongoDB (con descifrado profundo y autoconsistencia al iniciar sesión).
  * **Protección Anti-Abuso:** `express-rate-limit` (15 intentos cada 15 minutos por IP en login/recuperación/registros públicos; 300 peticiones/minuto en API general).
  * **Cabeceras HTTP:** Helmet 8.x (`nosniff`, HSTS, `Referrer-Policy: no-referrer`, ocultamiento de `X-Powered-By`).
  * **Control de Sesión:** Sesión única activa por usuario (detecta sesión en otro dispositivo, ejecuta *heartbeat* periódico y cierra sesión tras 15 minutos de inactividad).
* **Servicio de Notificaciones y Correo (Hallazgo Importante):**
  * **Bandeja Interna (Campanita) + Sincronización entre pestañas (`BroadcastChannel`):** **Operativa al 100%** en todos los módulos.
  * **Envío de Correo Externo (SMTP):** Depende de las variables de entorno `SMTP_HOST`, `SMTP_USER` y `SMTP_PASS` en el servidor. Cuando no están configuradas, el endpoint `/api/notifications/send-email` responde en modo `fallback_local`: la notificación queda registrada en la campanita interna del sistema, pero **no se envía por correo externo** (tampoco el correo de `/api/auth/recover-password`).

---

## 2. Acceso, Barra Superior, Navegación y Modales Globales

### A. Pantalla de Inicio de Sesión (`LoginPage`) y Registros Públicos
* **Funciones:** Autenticación contra MongoDB (por `usuarioLogin` o correo usando índice ciego cifrado + Bcrypt), verificación de sesión única, recuperación de contraseña, acceso a preinscripción pública y registro público de tutor vía QR.
* **Botones y Acciones:**
  * **`Ingresar al sistema` (submit):** Valida usuario y contraseña, verifica sesión única y abre el panel según el rol.
  * **`Cerrar sesión en el otro dispositivo e ingresar aquí`:** Aparece si el usuario ya tiene sesión activa en otro equipo; invalida la sesión anterior e inicia la nueva.
  * **`¿Olvidaste tu contraseña?` → `Enviar Restablecimiento` / `Cerrar`:** Solicita el correo, genera una contraseña temporal CSPRNG de 10 caracteres en el servidor, la actualiza en BD e intenta enviarla por SMTP (sin revelar si la cuenta existe).
  * **Formularios Públicos (`PublicPreenrollmentModal` / `PublicTutorRegistrationModal`):**
    * *Preinscripción Pública:* Seleccionar colegio, llenar datos del aspirante/tutor y adjuntar documentos. Botones: **`Enviar Solicitud de Preinscripción`**, **`Imprimir Comprobante`**, **`Registrar Otra Solicitud`**, **`Cancelar`**.
    * *Registro Público de Tutor (QR):* **`Buscar CURP`** (localiza hijos en el colegio), completar datos del tutor/segundo tutor y **`Registrar / Completar Alta`**, **`Iniciar Sesión en el Portal de Tutores`**.

### B. Barra Superior (`Header`)
* **Menú móvil (`Abrir menú de navegación`):** Abre/cierra el menú lateral en pantallas pequeñas.
* **Selector de Colegio Activo:** En sesión de Superusuario/Soporte muestra el colegio actual y permite regresar al panel global o cambiar.
* **Botón `Iniciar Drive` / `Drive Abierto`** *(Personal autorizado del colegio)*: Abre/cierra el módulo de entrega escolar vehicular (`DriveScreenModal`) e informa en tiempo real a los tutores si la fila está abierta.
* **Selector `Rol:`** *(Exclusivo Superusuario / sesión originada por Superusuario)*: Cambia temporalmente de vista/rol para probar permisos de cualquier perfil y volver a `Superusuario`.
* **Botón Campanita (`Notificaciones Oficiales`):** Muestra el contador de no leídas filtrado estrictamente por usuario, rol y colegio; abre `NotificationCenterModal`.
* **Botón Escudo (`Auditoría de Seguridad`):** *(Superusuario, Soporte, Administrador)* Abre `SecurityAuditModal`.
* **Menú de Usuario:**
  * **`Datos de acceso Superusuario`** *(Superusuario)*: Abre `SuperuserCredentialsModal`.
  * **`Mi Perfil (Datos y Contraseña)`**: Abre el módulo `mi_perfil`.
  * **`Auditoría de Seguridad (Bcrypt/Helmet)`**: Abre `SecurityAuditModal`.
  * **`Cerrar Sesión`**: Cierra sesión en backend (`/api/sessions/logout`) y limpia el estado local.
* **Botón Flotante `En Fila` / `✓ En Fila (Listo)`** *(Exclusivo Tutor)*: Ejecuta `triggerTutorEnFila()`, verifica si el Drive del colegio está abierto y si el alumno está en clase según su horario, o lo envía a la fila de entrega.

### C. Barra Lateral (`Sidebar`)
* **Navegación por bloques** (según permisos del rol y módulos habilitados en el plan del colegio): Panel Global, Mi Colegio, Administración/Finanzas, Control Escolar, Académico/Seguimiento, Portal de Tutores, Portal de Alumnos y Cuenta.
* **Botones de Cambio / Retorno:**
  * **`Cambiar Colegio`** *(Superusuario/Soporte)*: Lista desplegable rápida de colegios o retorno al **`Panel General Maestro (Global)`**.
  * **`Volver al Dashboard General`** *(al administrar un colegio)*: Regresa a la vista global.
* **Indicador de Estatus de Pago del Colegio:** Muestra badge (`Al corriente`, `Próx. venc.`, `Vencido`, `Pendiente`).
* **Botón `En Fila` (en portal de Tutor):** Mismo disparador rápido del sistema Drive.

### D. Modales Globales del Sistema
* **`NotificationCenterModal` (Bandeja de Notificaciones):** Lista filtrada por usuario/rol/colegio, vista de correo HTML institucional, botones **`← Volver a la lista`** y **`Cerrar`** (al abrir un mensaje lo marca como leído).
* **`SecurityAuditModal` (Auditoría de Seguridad):** Muestra estado en vivo de Bcrypt, Rate Limiting, Helmet, Sesión Única y Cifrado AES-256-GCM. Botones: **`Generar Hash Bcrypt`**, **`Copiar`**, **`Verificar Coincidencia`**, **`Actualizar estado`**, **`Cerrar Auditoría`**.
* **`DriveScreenModal` (Pantalla Drive Escolar):** Cola en tiempo real de tutores `En Fila`. Botones: **`Entregar Alumno`**, **`Retirar de la fila`**, **`Entregados`** (historial), **`Limpiar historial de entregados`**, **`Cerrar Drive`**.
* **`TutorEnFilaModal` (Respuesta de En Fila al Tutor):** Indica si cada hijo fue enviado a la pantalla Drive o si sigue en clase (materia/docente/aula/hora). Botones: **`Salir de Fila`**, **`Entendido`**.
* **Modal de Demostración Finalizada:** Bloquea el acceso de administradores cuyo colegio está en `Demo` vencida. Botones: **`Contactar`** (dispara alerta multicanal a Soporte/Superadmin), **`Cerrar Sesión`**.
* **Modal Pop-Push de Autorización de Soporte:** Aparece automáticamente al Administrador del colegio cuando Soporte solicita entrar a su plantel (si el Modo Soporte está inactivo). Botones: **`Aceptar`** / **`Rechazar`**.

---

## 3. Detalle Módulo por Módulo (Funciones y Botones)

### I. Módulos Globales (Superusuario y Soporte)

#### 1. Panel General Maestro (`GlobalDashboard`)
* **Funciones:** Vista ejecutiva multi-colegio con métricas globales, tarjetas por institución, estado de suscripción/pago y acceso directo a la administración de cada plantel.
* **Botones:** **`Agregar Colegio`** (abre alta en `Colegios`), **`Personalizar`** (escudo y colores del colegio), **`Ver Módulos`** (abre gestión de módulos del colegio), clic en tarjeta/botón de entrada al colegio.

#### 2. Colegios (`CollegesModule`)
* **Funciones:** Alta, edición, activación/desactivación y baja definitiva (con clave temporal de 1 minuto generada por el Administrador en `Mi Perfil`), asignación de módulos por plan (`Básico`, `Estándar`, `Institucional Pro`, `Campus Elite`), control de **`Modo Soporte`** (solo activable al alta; al desactivarse es irreversible y exige Pop-Push) y **`Modo Prueba`** (simulación de pagos).
* **Botones:** **`Agregar Nuevo Colegio`**, **`Guardar y Registrar Colegio`**, **`Editar Datos del Colegio`**, **`Guardar Cambios`**, **`Personalizar Escudo y Colores`**, **`Guardar Personalización`**, **`Gestionar Módulos`**, **`Plan Básico`**, **`Plan Estándar`**, **`Activar Todos (Elite)`**, **`Admin Activo / Admin Inactivo`**, **`Enviar credenciales de acceso al correo del administrador`** / **`Reenviar Credenciales por Correo`**, **`Modo Soporte: ACTIVO/INACTIVO`**, **`Desactivar Modo Soporte`**, **`Modo Prueba: ACTIVO/INACTIVO`**, **`Desactivar Colegio / Activar Colegio`**, **`Confirmar y Desactivar/Activar Colegio`**, **`Confirmar Baja y Eliminar Todo`**.

#### 3. Usuarios del Sistema (`UsersModule`)
* **Funciones:** Directorio global o por colegio de cuentas de usuario, alta con generación automática de `usuarioLogin` (inmutable) y contraseña aleatoria de 8 caracteres, asignación de niveles y grupos específicos para Coordinadores (`un_nivel` o `multinivel`), edición y eliminación.
* **Botones:** **`Registrar Nuevo Usuario`**, **`Un solo Nivel`**, **`Multinivel`**, **`Todos los grupos del nivel`**, **`Elegir grupos en específico`**, **`Todos`**, **`Limpiar`**, **`Restablecer a todos los grupos del nivel`**, **`Crear y Enviar por Correo`**, **`Enviar credenciales por correo electrónico`**, **`Editar Usuario`**, **`Guardar Cambios`**, **`Eliminar Usuario`** / **`Sí, Eliminar Usuario`**, **`Cancelar`**, **`Cerrar`**.

#### 4. Perfiles y Roles (`ProfilesModule`)
* **Funciones:** Creación, edición y eliminación de roles personalizados (además de los 12 roles base) y selección granular de módulos autorizados para cada perfil.
* **Botones:** **`+ Nuevo Perfil`**, **`Seleccionar Todos`**, **`Limpiar`**, **`Crear Rol de Usuario y Asignar Módulos` / `Guardar Cambios del Perfil`**, **`Editar módulos asignados a este perfil`**, **`Eliminar perfil personalizado`**, **`Eliminar Perfil`**, **`Cancelar`**.

#### 5. Matriz de Permisos y Orden de Menú (`PermissionsModule`)
* **Funciones:** Control de permisos por rol (Global o por Colegio específico), reordenamiento dinámico del menú lateral (`Sidebar`) por rol, y activación/desactivación del uso del sistema **Drive** por colegio.
* **Botones:** Pestañas **`Permisos de Módulos por Perfil`** y **`Uso de Drive por Colegio`**, **`Modo Global (Todos los Colegios)`** / selector de colegio, **`Activar Todos`**, **`Valores por Defecto`**, **`Restaurar Perfil`**, **`Guardar Permisos`**, **`Mover al inicio (Posición #1)`**, **`Subir`**, **`Bajar`**, **`Mover al final`**, **`Restaurar Orden Original`**, **`Activar Drive en Todos`**, **`Desactivar Drive en Todos`**, **`Activar Drive / Desactivar Drive`**.

#### 6. Planes, Operación y Contabilidad (`PlansBillingModule`)
* **Funciones:** Cambio de operación de colegios entre `Demo 1 Mes` y `Plan Permanente`, configuración de costo mensual y desglose fiscal (subtotal/IVA), captura de datos fiscales (RFC, Razón Social, Régimen, Uso CFDI), registro de facturas/cobros a colegios, recibos PDF y registro de gastos deducibles.
* **Botones:** Pestañas **`Colegios y Operación`**, **`Configurar Costo del Plan`**, **`Contabilidad y Facturación`**, filtros **`Todos` / `Plan Permanente` / `Demo 1 Mes`**, **`Pasar a Plan`**, **`Cambiar a Demo`**, **`Datos Fiscales / RFC Configurado`**, **`+ Capturar RFC y Razón Social`**, **`Guardar Datos Fiscales`**, **`Guardar Costo del Plan`**, **`Facturar / Cobro`**, **`Guardar Registro`**, **`Editar Cobro / CFDI`**, **`Recibo`**, **`Imprimir / Descargar PDF`**, **`Registrar Gasto / Egreso`**, **`Agregar Gasto`**, **`Guardar Gasto`**, **`Eliminar registro de gasto`**, **`Exportar Cédula Contable (CSV / Excel)`**.

#### 7. Comisiones de Plataforma (`PlatformFeeModule`)
* **Funciones:** Configuración de la comisión porcentual o monto por uso de plataforma (Global o por colegio específico) aplicada sobre cobros escolares.
* **Botones:** **`Usar Comisión Global en este Colegio`**, **`Guardar Comisión Vigente`**, selector de tipo/monto **`$` / `%`**.

#### 8. Bitácora de Actividades (`ActivityLogsModule`)
* **Funciones:** Registro auditable de todas las acciones realizadas en la plataforma con fecha, hora, usuario, rol, colegio, módulo y detalle; filtrado por fecha, exportación en `.TXT` y limpieza controlada (solo Superusuario).
* **Botones:** Filtros de fecha (**`Hoy`**, **`Todas las fechas`**, fechas específicas), **`Descargar Log .TXT`** → **`Guardar Archivo .TXT`**, **`Limpiar Bitácora mostrada`** → **`Confirmar Limpieza`**, **`Cancelar`**.

---

### II. Resúmenes / Dashboards de Colegio

#### 9. Dashboard Principal del Colegio (`CollegeDashboard`)
* **Funciones:** Vista ejecutiva del colegio activo (KPIs de matrícula, docentes, recaudación, accesos rápidos a módulos según permisos y listado rápido de pagos).
* **Botones:** **`Editar Escudo y Colores`**, **`Ver listado →`**, **`Gestionar cobros →`**, **`Detalle de pagos →`**, tarjetas de acceso rápido (**`Ciclo Escolar`**, **`Horarios`**, **`Calendario`**, **`Campus`**, **`Control de Alumnos`**, **`Asistencia QR Docente`**, **`Evaluaciones y Libreta Docente`**, **`Calificaciones`**, **`Docentes`**, **`Materias`**), filtros **`Todos` / `Pagados` / `Pendientes de Pago`**, **`Marcar Pendiente / Registrar Pago`**, **`Administrar`**.

#### 10. Resumen Escolar (`SchoolSummaryModule`) *(Directivo / Coordinador)*
* **Funciones:** Panel ejecutivo de seguimiento académico y operativo para Dirección/Coordinación (plantilla docente, materias/grupos, evaluaciones y asistencia).
* **Botones:** **`Plantilla Docente`**, **`Materias y Grupos`**, **`Evaluaciones`**, **`Control de Asistencia`**, **`Ver Alumnos`**, **`Ver todos`**.

#### 11. Resumen Psicológico (`PsychologySummaryModule`) *(Psicólogo)*
* **Funciones:** Panel con alertas de canalizaciones pendientes, sesiones recientes y accesos directos.
* **Botones:** **`Gestionar Expedientes Clínicos`**, **`Abrir Módulo Psicología`**, **`Calendario Escolar`**, **`Comunicados`**.

#### 12. Resumen Docente (`TeacherSummaryModule`) *(Docente)*
* **Funciones:** Vista personalizada del docente con promedio desglosado por cada grupo asignado, carga horaria y accesos directos a sus herramientas.
* **Botones:** **`Mis Bitácoras y Evaluaciones`**, **`Evaluar en Bitácora`**, **`Abrir Bitácora`**, **`Tareas y Exámenes`**, **`Pase de Lista QR`**, **`Planeaciones Docentes`**, **`Mi Horario de Clases`**.

---

### III. Administración y Operación del Colegio

#### 13. Campus y Sedes (`CampusModule`)
* **Funciones:** Alta y activación/desactivación de campus dentro de un colegio, asignación masiva de docentes y alumnos a cada campus y selección del campus activo en Control Escolar.
* **Botones:** **`Agregar Nuevo Campus`**, **`Guardar Campus`**, **`Desactivar / Activar`**, **`Asignar Maestros y Alumnos al Campus`**, **`Desmarcar todos / Seleccionar todos`**, **`Guardar Asignación de Campus`**, **`Elegir en Control Escolar / Administrando este Campus ✓`**, **`Cancelar`**.

#### 14. Ciclos Escolares y Asignaciones (`SchoolCyclesModule`)
* **Funciones:** Creación y edición de ciclos escolares con fechas de inicio y fin de clases (requisito para evaluaciones y calificaciones), y asignación de grupo, docente titular y materias por alumno o de forma masiva por grado.
* **Botones:** **`Crear Nuevo Ciclo Escolar`**, **`Guardar Ciclo Escolar`**, **`Editar fechas del ciclo`**, **`Eliminar ciclo`**, **`Asignación Masiva por Grado`** → **`Aplicar a Alumnos`**, **`Asignar Grupo, Docente y Materias`** → **`Desmarcar todas / Seleccionar todas`** → **`Guardar Asignación del Ciclo`**, **`Cancelar`**.

#### 15. Preinscripciones y Admisiones (`PreenrollmentModule`)
* **Funciones:** Gestión completa del flujo de admisión: configuración personalizada del formulario público (requisitos obligatorios/opcionales y conceptos de cuota de inscripción), generación de enlace y cartel QR público, aceptación (crea automáticamente Alumno, cuenta de Tutor y cuenta de Alumno con matrícula y credenciales), rechazo con motivo, confirmación de pago de inscripción y asignación oficial de grupo.
* **Botones:** Pestañas **`Pendientes`**, **`Aceptados`**, **`Rechazados`**, **`Configurar Formulario del Plantel`**; **`Copiar enlace público`**, **`Ver QR Preinscripción`** (**`Copiar Enlace`**, **`Imprimir Cartel`**), **`Abrir Formulario Aspirante`**, **`Descargar Archivo`**, **`Aceptar Inscripción`**, **`Negar Inscripción`** → **`Confirmar Rechazo`**, **`Enviar por correo`** (reenvío de credenciales al tutor), **`Confirmar Pago de Inscripción`** → **`Validar y Confirmar Pago`**, **`Asignar a Grupo Correspondiente / Cambiar Grupo`** → **`Confirmar Alta en Grupo`**, **`Agregar Requisito`**, **`Obligatorio / Opcional`**, **`Eliminar requisito`**, **`Agregar Concepto de Cuota`**, **`Eliminar concepto`**, **`Previsualizar Formulario`**, **`Guardar Configuración del Plantel`**.

#### 16. Padrón de Tutores (`TutorsModule`)
* **Funciones:** Directorio unificado de tutores (por preinscripción, QR o alta directa) con filtros por origen y grado, visualización de expediente familiar e hijos vinculados, generación de cartel QR de autoregistro, envío de mensajes o credenciales por correo, y exportación/impresión.
* **Botones:** **`Generar Código QR de Registro`** (**`Abrir Formulario en Vivo`**, **`Imprimir Cartel`**), **`Exportar CSV`**, **`Imprimir Directorio`**, **`Ver Expediente de Familia`**, **`Enviar credenciales al correo del tutor`**, **`Enviar Notificación por Correo`** → **`Enviar Correo al Tutor`**.

#### 17. Cobros y Conceptos (`BillingConceptsModule`)
* **Funciones:** Creación de conceptos de cobro (único o recurrente mensual), con o sin imagen, publicación inmediata o programada por fecha/hora, selección de alumnos visibles para padres, gestión de solicitudes de eliminación (autorización/rechazo), y acceso a pestañas de **`Descuentos por autorizar`** y **`Corte`**.
* **Botones:** Pestañas **`Conceptos de Cobro`**, **`Descuentos por autorizar`**, **`Corte`**; **`Nuevo Concepto de Cobro` / `Agregar Primer Concepto`**, **`Editar concepto`**, **`Cobro Único` / `Recurrente Cada Mes`**, **`Publicar Ahora` / `Programar Fecha y Hora`**, **`Sin Imagen` / `Lleva Imagen`** → **`Subir Imagen`**, **`Desmarcar todos / Seleccionar todos`**, **`Publicar Concepto de Cobro` / `Programar Concepto de Cobro`**, **`Solicitar / Confirmar`** (eliminación), **`Autorizar`** (aprobar eliminación), **`Rechazar`**.

#### 18. Descuentos (`DiscountsManager`)
* **Funciones:** Administración de descuentos por porcentaje (`%`) o monto fijo (`$`) aplicados sobre conceptos y alumnos seleccionados; el porcentaje se calcula sobre el **Monto total a publicar** (que incluye la comisión por uso de la plataforma). Incluye flujo de autorización (Aprobar y Aplicar / Rechazar) y pausa/reactivación o eliminación.
* **Botones:** **`Nuevo Descuento` / `Crear Primer Descuento`**, filtros **`Todos`**, **`Porcentajes (%)`**, **`Monto Fijo ($)`**, **`Porcentaje (%)` / `Monto Fijo ($)`**, **`+ Agregar` / `+ Agregar todos`**, **`Quitar`**, **`Guardar`**, **`Aprobar y Aplicar`**, **`Rechazar`**, **`Activo / En Pausa`**, **`Autorizar`** / **`Rechazar`** (eliminación), **`Enviar Solicitud / Sí, Eliminar`**, **`Cancelar solicitud`**.

#### 19. Corte y Pagos Recibidos (`BillingCorteModule`)
* **Funciones:** Control financiero de ingresos/pagos del colegio, filtros y paginación, visualización de desglose completo por alumno/concepto y exportación de corte.
* **Botones:** **`Exportar Corte`** (Excel), **`Dar de Alta Conceptos`**, **`Ver desglose completo de cobros`**, **`Anterior`**, **`Siguiente`**, **`Cerrar`**.

#### 20. Cafetería Escolar (`CafeteriaModule`)
* **Funciones:** Administración de catálogo de productos (precios, disponibilidad, fotos, categorías), recepción de órdenes pagadas por tutores y entrega presencial validada mediante escaneo del código QR de la credencial del alumno (con cámara web o cámara virtual de pruebas QR).
* **Botones:** Pestañas **`Productos`** y **`Órdenes por entregar`**, **`Nuevo Producto` / `Dar de Alta Primer Producto`**, **`Crear Producto / Guardar Cambios`**, **`Disponible / Agotado`**, **`Editar producto`**, **`Eliminar producto`** → **`Sí, Eliminar`**, **`Buscar con QR`**, **`Quitar Filtro QR`**, **`Entregar (Escanear QR)`**, **`Activar Cámara Web` / `Cámara de Pruebas QR`**, **`Girar`**, **`Detener / Pausar cámara`**, **`Simular QR Correcto`**, **`Simular QR Ajeno (Probar Error)`**, **`Validar`**, **`Ver Pedidos de este Alumno`**, **`Escanear Otro Alumno`**, **`Listo, Cerrar Ventana de Entrega`**.

#### 21. Personalizar Colegio (`CollegeCustomizerModule`)
* **Funciones:** Personalización visual del escudo institucional, colores (primario, secundario, texto de cabecera) y previsualización en vivo aplicada a la boleta oficial.
* **Botones:** **`Ver Boleta con este Escudo`**, **`Deshacer cambios`**, **`Abrir Boleta Completa con este Escudo`**.

---

### IV. Control Escolar y Académico

#### 22. Estudiantes / Control de Alumnos (`StudentsModule`)
* **Funciones:** Inscripción individual, importación masiva desde `.CSV` con plantilla, exportación de credenciales en Excel (`.xlsx` / `.xls`), asignación/cambio de grupo, generación e impresión de credenciales y hojas de códigos QR (5×5 cm) en PDF o impresión directa, emisión de boleta individual y baja de alumnos (individual o selección múltiple).
* **Botones:** **`Inscribir Nuevo Alumno`** → **`Guardar Inscripción`**, **`Importar Alumnos (.CSV)`** (`StudentCsvImportModal`: **`Descargar Formato Ejemplo (.CSV)`**, **`Importar Alumnos`**), **`Exportar Credenciales (.xlsx)`** (`StudentExcelExportModal`: **`Todo el Colegio`**, **`Grupo Específico`**, **`.XLSX` / `.XLS`**, **`Descargar Lista en Excel`**), **`Hojas QR (5x5 cm)`** (`StudentQrSheetsModal`: **`Marcar Todos`**, **`Desmarcar`**, **`Descargar Hoja QR en PDF`**, **`Imprimir Hojas de QR`**), **`Eliminar Seleccionados`**, **`Copiar credenciales del alumno`**, **`Asignar Grupo / Cambiar Grupo`** → **`Guardar Asignación de Grupo`**, **`QR`** (`StudentCredentialsModal`: **`Copiar Todo`**, **`Descargar PNG`**, **`Descargar PDF (5×5cm)`**, **`Imprimir Ficha`**), **`Boleta`** (`ReportCardModal`), **`Editar` → `Guardar Cambios`**, **`Eliminar alumno registrado`** → **`Sí, Eliminar Alumno`**, **`Anterior` / `Siguiente`**.

#### 23. Docentes y Planeaciones (`TeachersModule`)
* **Funciones:** Alta, edición y eliminación de docentes (crea su usuario de acceso automáticamente); asignación de nivel, grupos y materias; consulta de calendario de días sin clases; acceso al escáner QR de aula; y gestión/revisión de **Planeaciones Docentes** (subida de archivos `.PDF/.XLSX/.DOCX` o redacción con asistente pedagógico de 3 semanas, revisión/aprobación o solicitud de correcciones por Dirección/Coordinación).
* **Botones:** Pestañas **`Plantilla Docente`**, **`Calendario Días Sin Clases`**, **`Registrar Profesor`** → **`Registrar`**, **`Tomar Asistencia QR (Aula)` / `Abrir Escáner de Aula →`**, **`Enviar credenciales de acceso al correo del docente`**, **`Asignar`** → **`Guardar Asignación`**, **`Eliminar`** → **`Sí, Eliminar Docente`**, **`Subir Archivo (.PDF, .XLSX, .DOCX)`**, **`Crear Planeación (Asistente Piaget-Bruner)`** → **`Redactar con Asistente (3 Sem.)`** → **`Guardar Planeación Docente`**, **`Ver 3 Semanas`**, **`Comentar / Solicitar Correcciones`**, **`Solicitar Corrección / Complementación`**, **`Observación General`**, **`Aprobar Planeación`**, **`Guardar Comentario de Revisión`**, **`Eliminar planeación`**.

#### 24. Materias y Grupos (`SubjectsModule`)
* **Funciones:** Administración de la malla curricular por nivel, grado y grupo (asignación de docente, créditos, horas semanales) y gestión de carpetas/grupos por nivel educativo.
* **Botones:** Pestañas **`Malla de Materias`** y **`Grupos por Nivel`**, filtros por nivel y carpeta, **`Agregar Materia`** → **`Guardar`**, **`Agregar Grupo por Nivel` / `Añadir grupo`** → **`Guardar Grupo`**, **`Eliminar materia`**, **`Eliminar grupo personalizado`**.

#### 25. Calendario Escolar (`SchoolCalendarModule`)
* **Funciones:** Calendario institucional mensual con registro, edición y eliminación de eventos escolares, días feriados/suspensiones, Consejos Técnicos Escolares (CTE) y periodos vacacionales, visible para personal, docentes y tutores.
* **Botones:** **`+ Evento Escolar`**, **`+ Día Feriado / Suspensión`**, **`+ Consejo Técnico`**, **`+ Periodo Vacacional`**, **`Mes anterior`**, **`Mes siguiente`**, **`+ Registrar Fecha en [día]`**, **`Guardar en Calendario`**, **`Editar`**, **`Eliminar`**, **`Cancelar`**.

#### 26. Horarios y Roles de Grupo (`SchedulesModule`)
* **Funciones:** Construcción del horario semanal por grado/grupo y nivel; habilitación/deshabilitación del horario (lo cual controla si el botón **En Fila / Drive** consulta si el alumno está en clase o lo manda directo a fila); configuración de bloques horarios por nivel y copia automática semanal o cada 2 semanas.
* **Botones:** **`Habilitar Horario / Deshabilitar Horario`**, **`Modificar Horas / Agregar Horas`**, **`Agregar Hora`**, **`Restaurar por defecto`**, **`Copiar Semana Anterior`**, **`Copiar / Repetir Cada 2 Semanas`**, **`Guardar en Horario`**, **`Modificar`**, **`Quitar Bloque`**, **`Guardar`**, **`Cancelar`**, **`Listo`**.

#### 27. Evaluaciones y Libreta Docente (`EvaluationsModule`)
* **Funciones:** Definición de conceptos de evaluación del docente con reparto exacto del **100%** por periodo (mensual, bimestral, trimestral, cuatrimestral o semestral según el ciclo escolar activo); libreta/bitácora de registros con puntaje de conceptos, examen, conteo de tareas y opción de ajuste manual o cálculo automático.
* **Botones:** **`Ir a Crear Ciclo Escolar`** (si no hay ciclo activo), pestañas **`Conceptos de Evaluación %`** y **`Mis Bitácoras`**, selección de mes/periodo, **`Agregar Concepto`** (reparte o ajusta al 100%), **`Eliminar concepto y repartir 100% automáticamente`**, **`Guardar Periodo`**, **`Editar Conceptos`**, **`Ver en Bitácora`**, **`Siguiente Mes / Nuevo Periodo`**, **`Eliminar periodo guardado`**, **`Auto`** (volver a cálculo automático), **`Agregar o modificar calificación manualmente`**, **`Guardar`**.

#### 28. Calificaciones y Boletas (`GradesModule`)
* **Funciones:** Sábana oficial de calificaciones por periodo y promedio final; captura/edición de notas (restringida al docente asignado o personal autorizado); descarga individual o masiva en `.PDF` por grupo/colegio; e integración con el **Diseñador Visual de Boletas (`ReportCardDesignStudio`)**.
* **Botones:** **`Ir a Crear Ciclo Escolar`** (si no hay ciclo), pestañas **`Calificaciones`** y **`Boletas`**, **`Diseñar Boleta (Lienzo Visual)`** (`ReportCardDesignStudio`: **`Cuadrícula Guía`**, **`Restablecer`**, **`Guardar Diseño de Boleta`**, pestañas **`Elementos` / `Fondo y Marco` / `Plantillas`**, **`+ Texto`**, **`Centrar en Hoja`**, **`Con Borde / Sin Borde`**, **`Subir Fondo`**, **`Quitar imagen`**, **`Eliminar este bloque`**), **`Modificar calificación`**, **`Guardar`**, **`Imprimir Boleta Oficial`**, **`Descargar PDF`**, **`Descargar Boletas del Colegio (.PDF)`**, **`Descargar Todo el Colegio (.PDF)`**.

#### 29. Asistencia y Pase de Lista QR (`AttendanceModule`)
* **Funciones:** Control de asistencia en dos modalidades:
  1. **Escáner QR de Aula (Docente)** y **Registro Manual** (Presente `P`, Retardo `R`, Falta `F` calculados por hora de entrada del nivel y tolerancia; bloquea fechas futuras; fechas pasadas marcan `F` automático; solo el Coordinador asignado al grupo puede cambiar a Justificado `J`).
  2. **Modo Tótem (Kiosco entrada general del plantel)** con cámara web o cámara virtual QR.  
  Incluye revisión y resolución de justificantes enviados por tutores, vistas semanal/mensual/acumulada y exportación a Excel.
* **Botones:** Vistas **`Por Semana`**, **`Por Mes`**, **`Por Meses`**, **`Tolerancia (X min)`** → **`Guardar Configuración`**, **`Modo Tótem`** / **`Salir del Tótem ✕`**, **`Tomar Asistencia QR / Cerrar Escáner`**, **`Escanear QR`** (por fila/aula), **`Activar Cámara Web`**, **`Cámara Virtual QR`**, **`Girar / Voltear`**, **`Sonido On / Off`**, **`QR No Registrado / Desconocido`** (prueba), **`Registrar`**, **`Semana anterior / Hoy / Semana siguiente`**, **`Mes anterior / Mes siguiente`**, **`Todo el Ciclo` / `1er Semestre` / `2do Semestre`**, **`Exportar Mes (.xlsx)`**, **`Exportar Acumulado (.xlsx)`**, **`Ver Comprobante`** → **`Autorizar y Cambiar a [J]`** / **`No Cambiar Falta`**, **`Anterior / Siguiente`**.

#### 30. Tareas y Exámenes (`TasksExamsModule`)
* **Funciones:** Creación y publicación de Tareas, Proyectos y Exámenes interactivos (con banco de preguntas, imágenes, opciones, relación de columnas y pistas didácticas), guardado como borrador o publicación inmediata por grupo, vista previa simulada como alumno/clave, y revisión de evidencias entregadas.
* **Botones:** **`Crear Tarea o Proyecto`**, **`Crear Examen Interactivo`**, filtros **`Todos`**, **`Tareas`**, **`Proyectos`**, **`Exámenes`**, vistas **`Listado`** / **`Cuadrícula`**, **`Guardar Avances`** / **`Guardar Avances como Borrador`**, **`Publicar Tarea/Proyecto/Examen`**, **`Publicar Ahora`**, **`Editar`**, **`Eliminar`**, **`Vista Alumno / Clave`**, **`Ver Evidencias Recibidas`**, **`Agregar Pregunta`**, **`Agregar Opción`**, **`Agregar Par de Relación`**, **`Ocultar pista / Ver pista didáctica`**, **`Salir sin Guardar` / `Continuar Editando`**.

#### 31. Incidencias y Prefectura (`IncidentsModule`)
* **Funciones:** Registro y seguimiento de reportes conductuales (`Leve`, `Grave`, `Citatorio Tutor`, `Reconocimiento`), acuerdos con tutores, selección de destinatarios internos (`Tutor Legal`, `Coordinación`, `Prefectura`, `Dirección`, `Administración`, `Gabinete Psicología`) y cambio de estatus (`En seguimiento` / `Resuelto`).
* **Botones:** **`Levantar Incidencia`**, **`+ Tutor Legal`**, **`+ Coordinación`**, **`+ Prefectura`**, **`+ Dirección`**, **`+ Administración`**, **`+ Gabinete Psicología`**, **`Agregar` / `Quitar`**, **`Guardar Incidencia`**, **`⏳ En seguimiento / ✓ Resuelto`**, **`Cancelar`**.

#### 32. Psicología y Orientación (`PsychologyModule`)
* **Funciones:** Registro de sesiones psicopedagógicas generales con enlace directo al expediente clínico del alumno.
* **Botones:** **`Nueva Sesión Psicológica`**, **`Guardar Bitácora`**, **`Ver Expediente Completo`**, **`Ir al Módulo de Expedientes Individuales`**, **`Cancelar`**.

#### 33. Expedientes Clínicos de Psicología (`ExpedientesModule`)
* **Funciones:** Expedientes confidenciales individuales por alumno (antecedentes clínicos/familiares, impresión diagnóstica, adecuaciones en aula, acuerdos con tutor), atención de canalizaciones recibidas desde Comunicados/Incidencias, bitácora de sesiones, carga de evidencias/imágenes y generación de ficha clínica imprimible con membrete.
* **Botones:** Pestañas **`Expedientes por Alumno`** y **`Canalizaciones Recibidas`**, **`Abrir Expediente Ahora`**, **`Abrir Nuevo Expediente Individual`**, **`Guardar y Abrir Expediente` / `Actualizar Expediente`**, **`Abrir Expediente Completo / Clínico`**, **`Editar Ficha`**, **`Registrar Nueva Sesión`** → **`Guardar Sesión`**, **`+ Agregar Archivo o Imagen`** → **`Subir al Expediente`**, **`Visualizar`**, **`Eliminar evidencia`**, **`Imprimir Ficha`** → **`Imprimir / Guardar PDF`**, **`Volver a la App`**.

#### 34. Biblioteca Escolar (`LibraryModule`)
* **Funciones:** Publicación de libros digitales (`.PDF`) asignados por grupos del docente/colegio, previsualización como alumno y lectura en visor protegido (`ProtectedPdfViewerModal` con zoom y paginación).
* **Botones:** **`Publicar Libro para mis Alumnos`**, **`Elegir .PDF`**, **`Seleccionar todos mis grupos / Seleccionar solo uno`**, **`Abrir Libro (.PDF)` / `Visualizar como Alumno (.PDF)`**, **`Volver a Vista Docente / Visualizar como Alumno`**, **`Eliminar Libro`** → **`Sí, Eliminar Libro`**, **`Cancelar`**. *(En el visor PDF: `Alejar vista`, `Acercar vista`, `Restablecer zoom`, `Cerrar Lector`).*

#### 35. Comunicados y Avisos (`NoticesModule`)
* **Funciones:** Emisión y consulta de comunicados, circulares, incidencias o **Canalizaciones a Psicología** con enrutamiento automático inteligente por nivel escolar, grupos, alumno y usuarios en copia (CC); edición de comunicados y salto directo a Expedientes si es canalización.
* **Botones:** **`Emitir Comunicado / Aviso`**, filtros **`Todos`**, **`Recibidos de Admin / Coordinación / Dirección`**, **`Emitidos por mí`**, chips de **`CC`** (`Coord.`, `Prof.`, etc.), **`Emitir [Tipo]`**, **`Editar`**, **`Abrir Expediente de Psicología`**, **`Cerrar` / `Cancelar`**.

---

### V. Portal de Tutores, Portal de Alumnos y Cuenta

#### 36. Cuotas Escolares del Tutor (`TutorFeesModule`)
* **Funciones:** Consulta de adeudos por hijo vinculado (inscripción, colegiaturas y conceptos publicados), verificación de datos fiscales (RFC) antes de facturar, pago en línea con simulación de pasarela (`PaymentGatewaySimulator`: Tarjeta, SPEI, 3D Secure, Declinación) y descarga/impresión de comprobantes; al pagar inscripción cambia al alumno a estatus `inscrito` y confirma la preinscripción.
* **Botones:** Selector de hijo, **`En Fila (Recoger en Escuela)`**, **`Ver / Editar RFC en Mi Perfil` / `Dar de Alta RFC en Mi Perfil`**, **`Pagar en Línea`** (`Simular Pago Aprobado`, `Simular Transferencia SPEI`, `Simular 3D Secure`, `Simular Declinación`, `Validar y Autorizar`), **`Ver Recibo` / `Recibo`**, **`Imprimir / Descargar Comprobante`**.

#### 37. Mi Cafetería (`TutorCafeteriaModule`)
* **Funciones:** Catálogo escolar de cafetería por hijo seleccionado, carrito de compras, envío de pedidos y consulta de historial de compras con código QR de la credencial del alumno para recoger el pedido.
* **Botones:** Pestañas **`Realizar Compras`** y **`Mis Compras`**, filtro de categorías, **`Agregar al Carrito`**, **`Ver Carrito`**, **`Quitar`**, **`Confirmar y Enviar Pedido`**, **`Ver Credencial QR de Entrega`**, **`Ir a Realizar Compras`**, **`Cerrar`**.

#### 38. Historial Académico del Tutor (`TutorAcademicHistoryModule`)
* **Funciones:** Consulta por hijo de calificaciones por materia y periodo, promedio del ciclo, impresión de boleta oficial, revisión de faltas y envío de justificantes con archivo comprobante al Coordinador asignado al grupo.
* **Botones:** Selector de hijo, botones de periodo y **`Promedio Ciclo`**, **`Imprimir Boleta`**, **`Enviar Justificante`** → **`Enviar al Coordinador`**, **`Ir a Mi Perfil`**, **`Cerrar`**.

#### 39. Alumnos a mi Cargo (`TutorStudentsModule`)
* **Funciones:** Expediente completo de los hijos vinculados (matrícula, CURP, grupo, historial de asistencia), disparo directo del botón **En Fila (Drive)** con horario de recogida, envío de justificante de falta al Coordinador y accesos directos a boleta/notas/cuotas.
* **Botones:** **`En Fila (Recoger en Escuela)`**, **`Enviar Justificante / Comprobante de Falta`** → **`Enviar Justificante al Coordinador`**, **`Ver Boleta Oficial`**, **`Historial de Notas`**, **`Cuotas Escolares`**, **`Ir a Mi Perfil para Buscar por CURP`**, **`Cerrar`**.

#### 40. Mis Comunicados (`MyNoticesModule`) *(Tutor y Alumno)*
* **Funciones:** Tablero de lectura de comunicados, circulares y avisos dirigidos al tutor o alumno.
* **Botones:** **`Leer completo`**, **`Entendido / Cerrar`**.

#### 41. Portal del Alumno (`StudentPortalModule`)
* **Funciones:** Vista integral para el rol `alumno` que unifica `mis_tareas`, `mis_examenes`, `mis_comunicados` y `mi_biblioteca`: consulta y entrega de tareas con evidencia, respuesta interactiva de exámenes (con pistas de apoyo) y lectura de libros PDF en visor protegido.
* **Botones:** **`Marcar como entregada`**, **`Enviar Evidencia / Actualizar Evidencia`** → **`Confirmar Entrega`**, **`Responder Examen` / `Examen Respondido`** → **`Ver pista de apoyo / Ocultar pista`** → **`Entregar Examen`**, **`Abrir Libro (.PDF)`**, **`Cancelar`**, **`Cerrar`**.

#### 42. Mi Perfil (`UserProfileModule`) *(Todos los roles)*
* **Funciones:** Visualización de credencial digital del usuario, actualización de foto de perfil, cambio de contraseña (deshabilitado para alumnos por política de seguridad); **para Tutores:** vinculación de hijos por CURP, registro de segundo tutor (máx. 2) y captura de Datos Fiscales (RFC); **para Administrador del Colegio:** generador de **Clave de Baja Temporal (1 minuto)** requerida para eliminar el plantel en `Colegios`.
* **Botones:** **`Cambiar Foto`** → **`Seleccionar Archivo (JPG / PNG)`**, **`Buscar Alumnos por CURP`** → **`Aceptar y Vincular Alumnos`**, **`Editar` → `Guardar Segundo Tutor`**, **`Editar Datos Fiscales` → `Guardar Datos Fiscales (RFC)`**, **`Actualizar Mi Contraseña`**, **`Generar Clave de Baja (1 min) / Generar Nueva Clave (1 min)`**, **`Cerrar` / `Cancelar`**.

---

## 4. Catálogo Completo de Notificaciones del Sistema

Todas las notificaciones estándar pasan por `dispatchSystemEmailNotification` (bandeja interna **Campanita**, sincronización entre pestañas por `BroadcastChannel` y llamada a `/api/notifications/send-email` para envío SMTP a correos reales no internos), además de los canales especiales en tiempo real:

| Evento / Disparador | Módulo / Origen | Destinatarios / Roles | Canal(es) |
| :--- | :--- | :--- | :--- |
| **Alta de Nuevo Colegio** | `Colegios` / `AppContext` | Administrador asignado del colegio | Campanita + Correo SMTP + Broadcast |
| **Reenvío de Credenciales (Admin / Usuario / Docente / Tutor)** | `Colegios`, `Usuarios`, `Docentes`, `Tutores`, `Preinscripciones` | Usuario específico involucrado | Campanita + Correo SMTP + Broadcast |
| **Alta de Nuevo Usuario o Docente** | `Usuarios` / `Docentes` | Usuario o Docente recién creado | Campanita + Correo SMTP + Broadcast |
| **Cambio de Contraseña en Mi Perfil** | `Mi Perfil` | Usuario actual | Campanita + Correo SMTP + Broadcast |
| **Recuperación de Contraseña (`¿Olvidaste tu contraseña?`)** | `LoginPage` / API backend | Correo ingresado (si existe cuenta activa) | Correo SMTP directo (sin filtrar existencia) |
| **Registro de Tutor vía QR Público** | `PublicTutorRegistrationModal` | Tutor recién registrado | Campanita + Correo SMTP + Broadcast |
| **Solicitud de Preinscripción Recibida** | `PublicPreenrollmentModal` / `AppContext` | Tutor solicitante + Admin/Directivo | Campanita + Correo SMTP + Broadcast |
| **Preinscripción Aceptada** | `Preinscripciones` / `AppContext` | Tutor + Alumno (credenciales de ambos) + Aviso en tablero | Campanita + Correo SMTP + Aviso en `Comunicados` |
| **Preinscripción Rechazada** | `Preinscripciones` / `AppContext` | Tutor solicitante (con motivo) | Campanita + Correo SMTP + Broadcast |
| **Pago de Preinscripción / Inscripción Confirmado** | `Preinscripciones` y `Cuotas Escolares (Tutor)` | Tutor (y referencia a alumno) | Campanita + Correo SMTP + Broadcast |
| **Asignación de Grupo Oficial** | `Preinscripciones` / `AppContext` | Tutor + Alumno | Campanita + Correo SMTP + Broadcast |
| **Retardo en Escáner QR de Clase** | `Asistencia` (`AttendanceModule`) | Tutor del alumno + Prefecto + Directivo | Campanita + Correo SMTP + Broadcast |
| **Solicitud de Justificante Enviada por Tutor** | `Historial Académico (Tutor)` y `Alumnos a mi Cargo (Tutor)` | Coordinador asignado al grupo del alumno | Campanita + Correo SMTP + Broadcast |
| **Resolución de Justificante (Aprobado `[J]` o Rechazado)** | `Asistencia` (`AttendanceModule`) | Tutor del alumno | Campanita + Correo SMTP + Broadcast |
| **Levantamiento de Incidencia / Citatorio** | `Incidencias` (`IncidentsModule`) | Tutor + roles según gravedad (`Directivo`, `Prefecto`, `Coordinador`, `Psicólogo`, `Docente`) | Campanita + Correo SMTP + Broadcast |
| **Emisión de Comunicado / Circular / Canalización** | `Comunicados y Avisos` (`NoticesModule`) | Roles/usuarios/CC calculados por nivel, grupo y alumno | Campanita + Correo SMTP + Tablero `Comunicados` |
| **Envío Manual de Correo al Tutor** | `Tutores` (`TutorsModule`) | Tutor seleccionado | Campanita + Correo SMTP + Broadcast |
| **Botón `En Fila` (cuando el alumno ESTÁ en clase)** | `Header` / `Sidebar` / `TutorFees` / `TutorStudents` | Tutor (aviso urgente para estacionarse y esperar) + Modal en pantalla | Campanita + Correo SMTP + Modal `TutorEnFilaModal` |
| **Botón `En Fila` (cuando NO está en clase o horario inactivo)** | `AppContext` → `DriveScreenModal` | Pantalla Drive del personal escolar + Tutor | Estado en tiempo real (Storage/UI) + Modal `TutorEnFilaModal` |
| **Solicitud de Acceso de Soporte a un Colegio** | `AppContext` → `App.tsx` | Administrador del colegio (cuando Modo Soporte está inactivo) | **Pop-Push en tiempo real** (polling API + `StorageEvent`) |
| **Fin de Demo (Botón `Contactar`)** | Modal Demo Expirada (`App.tsx`) | Superusuario y Soporte | Campanita + Correo SMTP + Aviso multicanal (registro de alerta WhatsApp) |

---

## 5. Observaciones / Hallazgos del Check

1. **Envío de Correos Externos (SMTP):** La infraestructura de envío existe tanto en backend como en frontend, pero requiere tener configuradas `SMTP_HOST`, `SMTP_USER` y `SMTP_PASS` en el entorno del servidor; de lo contrario, las notificaciones funcionan correctamente en la campanita interna pero no se despachan a bandejas externas.
2. **Aislamiento de Notificaciones:** Se verificó que `isNotificationForUser` filtra estrictamente por `colegioId`, `rolesDestino` y `usuariosDestino` para evitar fugas de información entre colegios o hacia otros tutores/alumnos.
3. **Resguardo de Seguridad Verificado:** Las credenciales temporales y datos sensibles nunca quedan expuestos en tablas públicas ni respuestas abiertas, y la compilación y verificación de tipos completaron sin advertencias bloqueantes.
