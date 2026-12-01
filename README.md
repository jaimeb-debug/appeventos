# Eventos con amigos

App web instalable en el móvil (PWA) para gestionar los eventos del grupo: asistentes, fotos compartidas y sorteo de sitios en la mesa sin que las parejas queden juntas.

## Puesta en marcha

Necesitas **Node.js 22.13 o superior**.

1. Abre `config.js` y pon la contraseña del administrador en `ADMIN_PASSWORD`. El usuario es `chef`.
2. Instala y arranca:
   ```bash
   npm install
   npm start
   ```
3. Abre `http://localhost:3000`.

La primera vez que arranca, la app carga los usuarios y las parejas desde `seed/amigos.xlsx`. Esa carga solo ocurre si la base de datos todavía no tiene usuarios.

Los datos (base de datos SQLite, fotos y claves de notificación) se guardan en la carpeta `data/`. Haz copia de seguridad de esa carpeta.

## Publicarla en internet (necesario para el móvil)

La huella, las notificaciones y la instalación en el móvil **solo funcionan con HTTPS**. En `localhost` también funcionan, pero solo para hacer pruebas.

Opciones:
- **Servidor propio o VPS** con Docker:
  ```bash
  docker build -t eventos .
  docker run -d -p 3000:3000 -v eventos-data:/data -e ADMIN_PASSWORD=tuClave eventos
  ```
  Ponle delante un proxy con HTTPS (Caddy, Nginx + Let's Encrypt o Cloudflare Tunnel).
- **Render, Railway o Fly.io**: despliega el repositorio y añade un *disco persistente* montado en `/data` con `DATA_DIR=/data`. Sin disco persistente, las fotos y los usuarios se pierden en cada reinicio.

Si hay un proxy delante y la huella da error de "origin", define la variable `ORIGIN=https://tu-dominio.com`.

> ⚠️ La huella queda ligada al dominio. Si cambias de dominio, cada usuario tendrá que volver a activarla.

## Cómo se usa

### Acceso
- En la pantalla de entrada hay un desplegable con todos los nombres.
- **Primera vez:** la persona elige su nombre y crea su contraseña. El registro queda *pendiente*, y el admin recibe una notificación push en el móvil.
- El admin aprueba o rechaza desde 👥 **Usuarios**. Si rechaza, el usuario vuelve a estar "sin registrar".
- Una vez dentro, cada uno puede activar **Entrar con huella** (huella o Face ID). En la app instalada, la huella se pide automáticamente al abrirla.

### Instalar en el móvil
- **Android (Chrome):** aparece el aviso "Instalar la app", o usa el menú ⋮ → *Instalar aplicación*.
- **iPhone (Safari):** Compartir ⬆️ → *Añadir a pantalla de inicio*. En iPhone, las notificaciones solo funcionan con la app instalada (iOS 16.4 o superior).

### Notificaciones
- **Admin:** activa "Avisos de nuevos registros" en el inicio o en el perfil, desde el móvil donde quieras recibirlos.
- **Usuarios:** reciben avisos cuando los añaden a un evento, cuando se aprueba su acceso (si ya los tenían activados) y cuando se publican los sitios.

### Eventos (admin)
En la pestaña **⚙️ Configurar** de cada evento:
1. **Asistentes:** marca los usuarios de la app y añade invitados ad hoc (gente que no usa la app).
2. **Parejas:** se cargan automáticamente a partir de las parejas registradas. También puedes añadir o quitar parejas solo para ese evento.
3. **Mesas:** indica el número de mesas, las personas por mesa y la forma (rectangular o redonda). Después asigna quién se sortea en cada mesa, uno a uno o con 🎲 *Repartir al azar*.
4. **Sorteo:** pulsa *Sortear sitios*. El resultado solo lo ves tú hasta que pulsas **Publicar**; entonces se avisa a los asistentes.

**Reglas del sorteo para las parejas:**
- **Mesa rectangular:** no pueden estar contiguas en el mismo lado, ni justo enfrente, ni enfrente en diagonal.
- **Mesa redonda:** no pueden estar contiguas ni en el asiento opuesto (ni en sus vecinos si la mesa es de 8 o más).

Si no hay ninguna distribución posible, la app lo avisa. Por ejemplo, en una mesa de 6 con 3 parejas es geométricamente imposible.

### Fotos
Cualquier asistente puede subir fotos a la pestaña 📷 Fotos. Se reducen automáticamente en el móvil antes de subirlas, para que suban rápido. Cada uno puede borrar las suyas, y el admin puede borrar cualquiera.

### Usuarios (admin)
- Añadir, renombrar o eliminar usuarios, y cambiar si es chico o chica y quién es su pareja.
- **Importar Excel:** columna A chicos, columna B chicas; en la misma fila van las parejas. Los nombres que ya existen no se duplican.
- Resetear la contraseña y la huella de alguien que la haya olvidado.

## Estructura
```
config.js        ← contraseña del admin y ajustes
server.js        ← API (Express + SQLite integrado en Node)
seating.js       ← algoritmo del sorteo
seed/amigos.xlsx ← carga inicial de usuarios
public/          ← la app (HTML/CSS/JS, service worker, manifest, iconos)
```
"# appeventos" 
"# appeventos" 
