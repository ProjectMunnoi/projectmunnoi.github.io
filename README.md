# YARM Community

Portal de niveles de **Yet Another Rhythm Mania**. Los jugadores pueden descubrir y descargar mapas sin cuenta, publicar versiones bajo su nombre y comparar sus partidas para el mismo chart.

| Servicio | Recurso |
| --- | --- |
| Portal en GitHub Pages | [hadqueddani.github.io](https://hadqueddani.github.io/) |
| API REST en Cloudflare Workers | [Estado](https://yarm-community.yarm-cdfda6bf.workers.dev/api/health) · [Configuración pública](https://yarm-community.yarm-cdfda6bf.workers.dev/api/config) |
| Descubrimiento para Unity | [community-endpoint.json](https://hadqueddani.github.io/community-endpoint.json) |
| Metadatos y rankings | D1 `yarm-community` |
| ZIP y portadas | Workers KV `yarm-community-files` |
| Protección de cuentas | Widget Turnstile `YARM Community` ligado a `hadqueddani.github.io` |

## Arquitectura

GitHub Pages sirve el frontend estático desde la rama `main`. La API comprueba la sesión en cada escritura. La base D1 almacena cuentas, sesiones, reservas de almacenamiento, niveles, versiones, partidas, mejores resultados y denuncias. Los binarios residen en el almacén privado. El Worker verifica el estado de moderación antes de servir cada descarga.

El despliegue usa la modalidad sin facturación solicitada por el propietario. Workers KV guarda los archivos en piezas de 4 MiB y admite ZIP de 50 MB con una sola transferencia desde el cliente. KV tiene consistencia eventual entre ubicaciones. Durante la propagación, una primera lectura puede pedir que se reintente. La capa de objetos también implementa R2 Estándar para instalaciones que ya tengan ese servicio disponible. Este despliegue mantiene R2 desactivado.

### Publicación de un nivel

1. El autor envía los metadatos, el tamaño y el SHA-256 del ZIP. D1 reserva de forma atómica los bytes del nivel y de la portada dentro de ambas cuotas.
2. El cliente sube el ZIP y, si lo eligió, una portada PNG o JPEG. El Worker comprueba los bytes escritos y la huella. La reserva sigue privada.
3. La publicación inspecciona el directorio y las cabeceras locales del ZIP, descomprime con límites, verifica tamaños y CRC y lee los archivos que utilizará YARM. Valida la duración y cuenta las notas desde la pista jugable. Una transacción da visibilidad a la versión.
4. Cada versión conserva su descarga, portada, integridad y clasificación. El contador registra transferencias iniciadas por GET. Una consulta HEAD permite inspeccionar el archivo sin incrementar el contador.
5. Retirar un nivel lo hace inaccesible inmediatamente. Un proceso de limpieza elimina sus objetos y devuelve la reserva al confirmar la eliminación. También recupera las reservas abandonadas, las sesiones vencidas y los permisos de enlace caducados.

El perfil de contenido admite un nivel por ZIP, con `levelinfo.txt`, el chart de bloques exportado por YARM, efectos JSON o CSV, audio WAV/MP3/Vorbis y medios PNG/JPEG locales. La validación admite 128 entradas, hasta 96 MiB expandidos y un total de 4 MiB de texto. El perfil excluye extensiones ejecutables, Addressables, enlaces simbólicos, referencias remotas, vídeo y atlas XML. La portada independiente admite hasta 2 MB, 4096 píxeles por lado y 12 megapíxeles. Las comprobaciones estructurales se complementan con denuncias de los jugadores y moderación.

### Cuentas y partidas

Las cuentas utilizan sal individual, PBKDF2-HMAC-SHA256 y un secreto del Worker. Turnstile verifica el dominio y la acción de registro o de inicio de sesión. El navegador y Unity mantienen el token de sesión en memoria. D1 conserva su huella y fecha de caducidad. El cierre de sesión lo revoca. El acceso desde Unity usa un secreto aleatorio del dispositivo y su reto SHA-256. El usuario aprueba la conexión en el navegador y el juego canjea una autorización de un solo uso.

Antes de jugar, Unity solicita una partida asociada al usuario y a una versión publicada. Al terminar, la API valida la vigencia, el tiempo transcurrido, el total de juicios y los límites de combo. Calcula los puntos sobre un millón y la precisión utilizando los pesos del modo. Una partida sólo puede recibirse una vez. El ranking conserva el mejor resultado sin modificadores de cada jugador y desempata por combo y antigüedad. Los envíos con modificadores quedan registrados. Los híbridos que mezclan eventos exclusivos de ambos jueces pueden descargarse y jugarse; sus juicios agregados son insuficientes para clasificarlos.

El registro de puntuaciones conserva el histograma, la versión del juego, el identificador de repetición opcional y `verification=summary-v1`. Un cliente modificado aún puede construir un histograma plausible. El siguiente nivel de verificación requiere reproducir entradas temporizadas contra el chart en el servidor y registrar su veredicto. Los resultados actuales acreditan consistencia del resumen.

### Contrato HTTP

Todas las rutas de la tabla parten de `/api`. Las operaciones que requieren una cuenta leen `Authorization: Bearer <token>`. Los datos de formulario se envían como JSON. Los errores de la aplicación devuelven un estado HTTP y un mensaje en el campo `error`.

| Operación | Ruta | Acceso |
| --- | --- | --- |
| Estado y límites | `GET /health`, `GET /config` | Público |
| Crear cuenta, iniciar y cerrar sesión | `POST /auth/register`, `POST /auth/login`, `POST /auth/logout` | Turnstile para las dos primeras, sesión para la última |
| Autorizar y canjear el acceso de Unity | `POST /auth/connect`, `POST /auth/exchange` | Jugador en el navegador y secreto de un solo uso en el dispositivo |
| Cuenta actual y perfil público | `GET /me`, `GET /profiles/{id}` | Sesión para la cuenta actual |
| Buscar un nivel y consultar versiones | `GET /levels`, `GET /levels/{id}` | Público |
| Descargar ZIP o portada | `GET /levels/{id}/versions/{v}/download` o `/cover` | Público |
| Reservar espacio y publicar una versión | `POST /uploads`, `PUT /uploads/{id}/package`, `PUT /uploads/{id}/cover`, `POST /uploads/{id}/publish` | Autor |
| Retirar o denunciar un nivel | `DELETE /levels/{id}`, `POST /levels/{id}/reports` | Autor para retirar, jugador para denunciar |
| Abrir partida y enviar sus juicios | `POST /runs`, `POST /runs/{id}/score` | Jugador |
| Consultar los 100 mejores resultados | `GET /levels/{id}/versions/{v}/ranking` | Público |
| Ver y resolver denuncias | `GET /admin/reports`, `PATCH /admin/reports/{id}` | Moderador o administrador |
| Consultar el consumo del mes | `GET /admin/metrics` | Administrador |

El catálogo acepta `q`, `author`, `difficulty`, `minBpm`, `maxBpm`, `sort` y `offset`. Devuelve páginas de hasta 24 niveles con `items` y `hasMore`. La reserva contiene `title`, `description`, `bpm`, `difficulty`, `size`, `sha256`, `coverSize` y `coverType`. Para una actualización se incluye el `levelId` anterior. Cada PUT envía los bytes directamente con el tamaño declarado en la reserva. Tanto el ZIP como la portada de una versión publicada son inmutables.

## Límites y costes

| Límite inicial | Valor |
| --- | ---: |
| ZIP por versión | 50 000 000 bytes |
| Portada | 2 000 000 bytes |
| Reserva por autor | 125 000 000 bytes |
| Reserva global | 600 000 000 bytes |
| Solicitudes admitidas por la API | 15 000 al día |
| Solicitudes por dirección IP | 180 por minuto |
| Operaciones del almacén | 50 000 lecturas, 700 escrituras y 800 borrados al día |
| Creación de reservas | 18 por usuario y día |
| Apertura de partidas | 45 por usuario y hora |

Los topes están en `backend/wrangler.json`. El servicio los evalúa antes de aceptar reservas u operaciones. El panel de administración muestra los archivos, bytes almacenados y reservados, solicitudes y operaciones del mes UTC. Los contadores de operaciones incluyen intentos reservados antes del acceso al almacén. El panel de Cloudflare proporciona las métricas de facturación de la cuenta completa.

Coste incremental previsto de este despliegue dentro del plan gratuito **USD 0**. KV Free ofrece 1 GB, 100 000 lecturas y 1 000 escrituras al día. Al superar el límite gratuito, Cloudflare rechaza la operación. Workers Free incluye 100 000 solicitudes diarias. D1 Free incluye 5 millones de filas leídas y 100 000 escritas al día. Las cuotas del proveedor se comparten con los demás proyectos de la cuenta. [Precios de KV](https://developers.cloudflare.com/kv/platform/pricing/) · [Workers](https://developers.cloudflare.com/workers/platform/pricing/) · [D1](https://developers.cloudflare.com/d1/platform/pricing/) · [Turnstile](https://developers.cloudflare.com/turnstile/plans/) · [GitHub Pages](https://docs.github.com/en/pages/quickstart)

## Operación

Se verificó el despliegue con Node 24.22.3, Wrangler 4.170.0 y GitHub CLI 2.106.0. Wrangler está fijado en el proyecto. Las variables privadas locales y el archivo de configuración generado para producción están excluidos de Git. `_config.yml` excluye el backend de la publicación de Pages.

Desde `backend`, prepara y arranca el entorno local con Node 22.12 o posterior.

```sh
npm ci
node scripts/local-secrets.mjs
npm run migrate:local
npm run dev
```

En otra terminal, desde `backend`, `node scripts/serve-portal.mjs` sirve el frontend en el origen local autorizado. `npm test` ejecuta las pruebas del lector. `node scripts/smoke.mjs` recorre cuentas, publicación, integridad, puntuaciones, moderación y eliminación a través de HTTP. Utiliza las claves oficiales de prueba de Turnstile únicamente en loopback.

Para un despliegue autorizado, `node scripts/provision.mjs --prepare` reutiliza o crea los recursos, genera la configuración local y aplica las migraciones remotas. `node scripts/provision.mjs` publica el Worker, carga sus secretos desde memoria, verifica `/health` y actualiza los dos archivos públicos de descubrimiento. Publica el frontend mediante un commit a `main`. La primera vez, Wrangler pide autorización personal. En una cuenta con varias organizaciones se selecciona la cuenta mediante `CLOUDFLARE_ACCOUNT_ID`.

Cada primera cuenta nace con rol de jugador. Un operador con acceso a D1 puede asignar un rol a un UUID explícito. El UUID aparece en el enlace público del perfil. Desde `backend` se ejecuta `node scripts/set-role.mjs UUID moderator --remote` o `node scripts/set-role.mjs UUID admin --remote`. El cambio surte efecto en las peticiones posteriores. El rol `user` permite volver a permisos de jugador.

La auditoría HTTP en producción se lanza con `node scripts/smoke.mjs --remote`. `--boundary` añade una transferencia de 50 MB. El operador necesita acceso a D1 para crear y retirar dos identidades QA efímeras. Las cuentas de prueba remotas evalúan las rutas autenticadas sin automatizar un reto humano de Turnstile. El script sólo limpia los identificadores que creó en esa invocación.

El SDK de Unity reside en `Assets/YarmCommunity` del proyecto del juego. Desde **Inicio → Comunidad** se puede conectar la cuenta, instalar una versión y jugarla desde **Instalados**. El juego conserva un recibo local asociado al nivel y su versión. En una partida clasificada comprueba el contenido cargado y envía los juicios de `GManager` al terminar. La dirección de producción se obtiene del JSON público de descubrimiento.

## Informe de verificación · 1 de diciembre de 2026

| Entorno | Resultado observado |
| --- | --- |
| GitHub Pages | Portada y recursos públicos por HTTPS, descubrimiento de la API correcto y código del backend excluido del sitio servido. |
| Navegador sobre producción | Una cuenta temporal se registró con el widget de Turnstile del dominio real, abrió su perfil, cerró sesión y volvió a entrar con su contraseña. |
| Worker, D1 y KV en producción | Subida con portada, dos versiones con rankings independientes, descarga anónima, búsqueda y validación de propiedad. Un ZIP de exactamente 50 000 000 bytes volvió con el mismo SHA-256. |
| Puntuaciones y moderación | Un envío válido registró 1 000 000 de puntos. El Worker rechazó el segundo envío de la misma partida y una distribución imposible de juicios. Ocultar el nivel devolvió 404 en su descarga. Restaurarlo restituyó el acceso. |
| Cuotas y contenido | Las pruebas automatizadas comprueban las reservas concurrentes contra las cuotas global e individual, la liberación de espacio después del borrado, los hashes, los formatos de archivo y las diferencias de puntuación por modo. Se validaron tres exportaciones existentes de YARM. |
| Unity 6000.3.8f1 | El ensamblado compiló en el proyecto. Un reproductor de prueba Windows x64 compilado con IL2CPP y stripping alto completó el enlace de cuenta, la publicación, la descarga con progreso, la reutilización de la caché y el ranking contra workerd local. |
| Menú y gameplay de YARM | En Play Mode se pulsó el botón real de Comunidad, se instaló la versión del catálogo y se abrió mediante el cargador del juego. Al terminar un mapa de dos notas con dos fallos, el ranking local recibió una fila con cero puntos y versión de YARM 0.0.3. |

Los datos de prueba de producción se retiraron. El propietario dejó la asignación de la primera cuenta administradora para más adelante. La distribución de una nueva versión del juego a los jugadores queda a cargo del proceso de lanzamiento del proyecto.
