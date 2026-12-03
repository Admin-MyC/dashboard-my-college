# Guía de Despliegue: My College (GitHub + Vercel + MongoDB Atlas + Render)

Esta guía describe paso a paso cómo publicar el proyecto en producción para atender más de 100 colegios e instituciones con persistencia en MongoDB.

---

## 1. Subir el proyecto a GitHub

En tu terminal local dentro de la carpeta del proyecto:

```bash
# 1. Inicializar git si no lo has hecho
git init

# 2. Agregar todos los archivos
git add .

# 3. Crear el commit inicial
git commit -m "feat: plataforma My College con backend Node.js, Express y MongoDB Atlas"

# 4. Crear tu repositorio en github.com (ej. https://github.com/tu-usuario/my-college.git)
git remote add origin https://github.com/tu-usuario/my-college.git
git branch -M main

# 5. Subir a GitHub
git push -u origin main
```

---

## 2. Configurar MongoDB Atlas

1. Entra a [MongoDB Atlas](https://www.mongodb.com/cloud/atlas) y crea tu clúster (el plan M0 gratuito es ideal para empezar).
2. En **Database Access**: crea un usuario con permisos de lectura y escritura (ej. `mycollege_admin`).
3. En **Network Access**: agrega la IP `0.0.0.0/0` para permitir conexiones desde la nube.
4. En **Database > Connect > Drivers**: copia tu cadena de conexión:
   ```text
   mongodb+srv://mycollege_admin:<TU_PASSWORD>@cluster0.abcde.mongodb.net/mycollege_db?retryWrites=true&w=majority
   ```

---

## 3. Despliegue en Vercel (Frontend + Serverless API Directa a MongoDB)

1. Ve a [vercel.com](https://vercel.com) e inicia sesión con tu cuenta de GitHub.
2. Haz clic en **Add New Project** e importa tu repositorio `my-college`.
3. Vercel detectará automáticamente la configuración Vite y las funciones Serverless en `/api`.
4. **IMPORTANTE (Conexión a Base de Datos y Cifrado en Vercel):**
   - Antes o después del despliegue, ve a **Settings > Environment Variables** en tu proyecto de Vercel.
   - Agrega las variables requeridas:
     - **Key:** `MONGODB_URI` — **Value:** Tu cadena de conexión de MongoDB Atlas (ej. `mongodb+srv://...`).
     - **Key:** `DATA_ENCRYPTION_KEY` — **Value:** **Exactamente la misma clave de 64 caracteres hexadecimales** configurada en AI Studio / tu servidor principal para cifrado AES-256-GCM.
     - *(Opcional recomendado)* `SESSION_SECRET` — Misma cadena secreta aleatoria (>= 32 caracteres) entre instancias si deseas fijar la firma de sesión por entorno (si se omite, el servidor la sincroniza automáticamente en MongoDB).
   - **CRÍTICO:** Si AI Studio y `dashboard.mycollege.com.mx` (Vercel) comparten la misma base de datos MongoDB Atlas, **ambos deben tener exactamente el mismo `DATA_ENCRYPTION_KEY`**; de lo contrario, los usuarios cifrados desde un entorno no podrán iniciar sesión en el otro cuando se actualice la base de datos.
5. Haz clic en **Deploy** (o Redeploy si agregaste las variables después).
6. Para conectar tu propio dominio (ej. `dashboard.mycollege.com.mx`):
   - Ve a **Settings > Domains** en tu proyecto de Vercel.
   - Agrega tu subdominio o dominio y configura el registro CNAME que indica Vercel.

---

## 4. Despliegue del Backend (Render.com / Servidor Node.js)

Para que el backend procese las peticiones a MongoDB:
1. Ve a [render.com](https://render.com) e inicia sesión con GitHub.
2. Haz clic en **New > Web Service**.
3. Selecciona tu repositorio de GitHub `my-college`.
4. Configura los siguientes campos:
   - **Runtime:** Node
   - **Build Command:** `npm install && npm run build`
   - **Start Command:** `npm run start` (o `node dist/server.js` / `npx tsx server.ts`)
5. En **Environment Variables**:
   - `MONGODB_URI`: Tu URL de MongoDB Atlas.
   - `DATA_ENCRYPTION_KEY`: **Exactamente la misma clave** usada en AI Studio / Vercel.
   - `NODE_ENV`: `production`
   - `PORT`: `3000` (o el asignado por Render)
6. Haz clic en **Create Web Service**.

¡Listo! Al conectarse, la base de datos se sembrará automáticamente con los colegios iniciales y mantendrá sincronizados todos los cambios en tiempo real.
