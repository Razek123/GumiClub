# Gumi Club — Cómo publicarla

## 1. La app

Todo lo que llega a `main` se publica solo en https://razek123.github.io/GumiClub/ en 1 o 2 minutos.

## 2. Reglas de Firestore

Solo cuando cambie `firestore.rules`: [Firebase Console](https://console.firebase.google.com) → proyecto **gumi-club** → Firestore Database → **Reglas** → pega todo el archivo → **Publicar**. Firebase guarda el historial, por si quieres volver atrás.

## 3. Alertas con pantalla bloqueada

El servidor vive en la carpeta `push/` (Cloudflare Worker `gumi-avisos`, plan gratis). No tiene claves que configurar: las crea solo la primera vez. Solo cuando cambie esa carpeta, desde una computadora con sesión en Cloudflare:

```
cd push
npx wrangler deploy
```

Su dirección está en `config.js` (`GUMI_PUSH_ENDPOINT`). **No borres el Worker**: se perderían las llaves y cada persona tendría que volver a registrar su celular abriendo la app.

Cada persona toca 🔔 → **Activar alertas en pantalla bloqueada** → **Permitir**, una vez por celular. Con **Enviar prueba a este celular** se comprueba.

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
