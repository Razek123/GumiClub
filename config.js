// =====================================================================
//  CONFIGURACIÓN DE FIREBASE — datos de TU proyecto
//  (Firebase → Configuración del proyecto → Tus apps → Configuración)
//  Reemplaza solo lo que está entre comillas. No borres las comillas.
// =====================================================================
window.GUMI_FIREBASE = {
  apiKey: "AIzaSyBfIHIhtYRMOwEWgMxOqXrkKvVLymej1-o",
  authDomain: "gumi-club.firebaseapp.com",
  projectId: "gumi-club",
  storageBucket: "gumi-club.firebasestorage.app",
  messagingSenderId: "237926318626",
  appId: "1:237926318626:web:3e424111bbaa09271e407b"
};

// =====================================================================
//  ALERTAS CON PANTALLA BLOQUEADA (v3.5) — pasos en DESPLIEGUE-v3.5.md
//  Mientras digan "PEGA...", los avisos dentro de la app funcionan igual.
//  Los dos valores son públicos: aquí NO va la cuenta de servicio.
// =====================================================================
// Firebase → Configuración del proyecto → Cloud Messaging →
// Certificados push web → "Par de claves"
window.GUMI_VAPID_KEY = "PEGA_AQUI_TU_CLAVE_VAPID";

// Dirección de tu Cloudflare Worker, ej. https://gumi-push.tu-cuenta.workers.dev
window.GUMI_PUSH_ENDPOINT = "PEGA_AQUI_LA_URL_DE_TU_WORKER";
