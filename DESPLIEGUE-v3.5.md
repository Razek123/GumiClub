# Gumi Club v3.5 — Cómo publicarla

**Sigue el orden.** Las reglas van primero: sin ellas, Cotizaciones, los avisos y las notas privadas no pueden guardar. La v3.0 sigue funcionando con las reglas nuevas.

## 1. Reglas de Firestore (obligatorio)

1. [Firebase Console](https://console.firebase.google.com) → proyecto **gumi-club** → Firestore Database → **Reglas**.
2. Copia primero las reglas actuales en una nota, por si quieres volver atrás.
3. Borra todo, pega el contenido de `firestore.rules` y toca **Publicar**.

## 2. Publicar la app

1. Acepta (merge) el pull request en `main`.
2. En 1 o 2 minutos se actualiza https://razek123.github.io/GumiClub/
3. En Firebase → Authentication → Settings → **Dominios autorizados**, agrega `razek123.github.io` si no aparece.
4. Entra a App Madre → **Ajustes** y revisa que tu CLABE real esté guardada. La de ejemplo ya no se muestra.

Con esto ya funciona todo, menos las alertas con la pantalla bloqueada.

## 3. Alertas con pantalla bloqueada (opcional, gratis)

**A. Clave web.** Firebase → ⚙️ Configuración del proyecto → **Cloud Messaging** → Certificados push web → **Generar par de claves**. Copia la clave.

**B. Cuenta de servicio.** ⚙️ Configuración del proyecto → **Cuentas de servicio** → **Generar nueva clave privada**. Se descarga un `.json`.

> ⚠️ Ese archivo da acceso total a tu base de datos. No lo subas a GitHub ni lo mandes por chat. Solo se pega en Cloudflare, como secreto.

**C. Worker.** En [Cloudflare](https://dash.cloudflare.com) → Workers & Pages → crea un Worker llamado `gumi-push`, reemplaza su código por `worker.js` y despliégalo. Después, en Settings → **Variables and Secrets**, agrega:

| Nombre | Tipo | Valor |
|---|---|---|
| `FIREBASE_SERVICE_ACCOUNT` | Secret | Todo el contenido del `.json` |
| `FIREBASE_WEB_API_KEY` | Secret | La `apiKey` de `config.js` |
| `ALLOWED_ORIGIN` | Text (opcional) | Por defecto GitHub Pages y `https://gumi-club.netlify.app`. Para varios, sepáralos con coma |
| `APP_URL` | Text (opcional) | Por defecto `https://razek123.github.io/GumiClub/` |

**D. Conectar.** En `config.js` cambia los dos valores que dicen `PEGA...`: `GUMI_VAPID_KEY` (paso A) y `GUMI_PUSH_ENDPOINT` (la dirección `https://gumi-push....workers.dev`). Estos dos sí son públicos.

**E. Activar.** Cada persona toca 🔔 → **Activar alertas en pantalla bloqueada**, una vez por celular.

## 4. Pruebas

**Android (Chrome)**
- [ ] Crear una cuenta de prueba: llega la alerta a la campanita de App Madre.
- [ ] Hacerla Estrella y mandar dos solicitudes VIP seguidas.
- [ ] Activar alertas, bloquear el celular y ponerle un sello desde App Madre: llega la notificación.
- [ ] Tocarla con la app cerrada: abre la pestaña correcta.

**iPhone (iOS 16.4 o más)**
- [ ] En Safari, sin instalar: la campanita explica cómo instalarla.
- [ ] Compartir → Agregar a pantalla de inicio, abrir desde el ícono y activar alertas.
- [ ] Repetir la prueba con el celular bloqueado.

**App Madre**
- [ ] 🧮 Cotizar → Cargar ejemplo: $325.00, $130.00, $455.00 y $ (45.00) a favor.
- [ ] Guardar, abrir, duplicar y Mandar a Pedido con la cuenta de prueba.
- [ ] Enviar un aviso a "Solo Estrella VIP".

## Actualizaciones automáticas

La app revisa si hay versión nueva al abrirla, al volver a ella y cada 5 minutos. Se recarga sola cuando nadie está escribiendo ni tiene algo abierto; si no, muestra el botón "Nueva versión · Actualizar". Basta con publicar en `main`.

Para que el sitio de Netlify también se actualice solo, conéctalo una vez a este repositorio: Netlify → tu sitio → configuración de **Build & deploy** → **Link repository** → `GumiClub`, rama `main`, sin comando de build y con la carpeta de publicación en la raíz.

## Bueno saber

- **Clientas que ya instalaron la app de Netlify:** conservan cuenta, sellos y pedidos. Si subes esta misma versión a Netlify (Deploys → arrastra la carpeta), su app se actualiza sola, sin reinstalar. Las clientas nuevas usan el enlace de GitHub.
- **Imprimir / PDF muestra tus costos y tu ganancia.** Es tu hoja interna. Para la clienta usa el botón de WhatsApp, que solo manda total, anticipo y nota.
- **Eliminar a una clienta es definitivo.** Para readmitirla, borra su documento en Firestore → `clients` y podrá entrar con una tarjeta nueva.
- **Volver a la versión anterior:** en GitHub, abre el pull request y toca **Revert**.
