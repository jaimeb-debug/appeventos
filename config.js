// ==========================================================
//  CONFIGURACIÓN
// ==========================================================
module.exports = {
  // Usuario administrador (fijo)
  ADMIN_USER: 'chef',
  // >>> PON AQUÍ LA CONTRASEÑA DEL ADMINISTRADOR <<<
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || 'CAMBIAME',

  // Puerto del servidor
  PORT: process.env.PORT || 3000,

  // Nombre que se muestra en la app
  APP_NAME: 'Eventos',

  // Email de contacto para las notificaciones push (requisito del estándar VAPID)
  VAPID_CONTACT: 'mailto:admin@example.com',

  // Tamaño máximo por foto (MB)
  MAX_PHOTO_MB: 15,
};
