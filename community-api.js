const settings = window.YARM_CONFIG || {};
const configured = String(settings.apiBase || "")
  .trim()
  .replace(/\/+$/, "");
function publicBase() {
  if (!configured) return "";
  try {
    const url = new URL(configured, location.href);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    )
      return "";
    return url.href.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export const apiBase = publicBase();
export const session = { token: "", user: null };
export const publicSettings = {
  turnstileSiteKey: settings.turnstileSiteKey || "",
  maxLevelBytes: 0,
  maxCoverBytes: 0,
};
let configRequest;
export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}
export function assetUrl(value) {
  if (!value || !apiBase) return "";
  try {
    const url = new URL(value, apiBase + "/");
    return url.origin === new URL(apiBase).origin &&
      !url.username &&
      !url.password
      ? url.href
      : "";
  } catch {
    return "";
  }
}
export function encode(value) {
  return encodeURIComponent(String(value));
}

export async function api(
  path,
  { method = "GET", body, signal, auth = true } = {},
) {
  if (!apiBase)
    throw new ApiError("El portal todavía no tiene una API configurada.");
  const headers = { Accept: "application/json" };
  const init = {
    method,
    headers,
    signal,
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
  };
  if (auth && session.token) headers.Authorization = "Bearer " + session.token;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(apiBase + path, init);
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ApiError(
      "No se pudo conectar con el servicio. Revisa tu conexión y vuelve a intentarlo.",
    );
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (auth && response.status === 401 && session.token) {
      session.token = "";
      session.user = null;
      window.dispatchEvent(new Event("yarm-session"));
    }
    throw new ApiError(
      typeof data.error === "string"
        ? data.error
        : "La solicitud no se pudo completar (" + response.status + ").",
      response.status,
    );
  }
  return data;
}
export function config() {
  if (!configRequest)
    configRequest = api("/config", { auth: false })
      .then((data) => {
        Object.assign(publicSettings, data);
        return publicSettings;
      })
      .catch((error) => {
        configRequest = null;
        throw error;
      });
  return configRequest;
}
export function setSession(data) {
  session.token = data?.token || "";
  session.user = data?.user || null;
  window.dispatchEvent(new Event("yarm-session"));
}
export function uploadFile(path, file, contentType, signal, onProgress) {
  return new Promise((resolve, reject) => {
    if (!apiBase || !session.token) {
      reject(new ApiError("Inicia sesión para publicar.", 401));
      return;
    }
    if (signal.aborted) {
      reject(new DOMException("Envío cancelado", "AbortError"));
      return;
    }
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    signal.addEventListener("abort", abort, { once: true });
    request.onloadend = () => signal.removeEventListener("abort", abort);
    request.open("PUT", apiBase + path);
    request.setRequestHeader("Content-Type", contentType);
    request.setRequestHeader("Authorization", "Bearer " + session.token);
    request.timeout = 300000;
    request.upload.onprogress = (e) =>
      onProgress(e.loaded, e.total || file.size);
    request.onerror = () =>
      reject(
        new ApiError(
          "Se interrumpió el envío. Puedes reintentar con los mismos archivos.",
        ),
      );
    request.ontimeout = request.onerror;
    request.onabort = () =>
      reject(new DOMException("Envío cancelado", "AbortError"));
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        resolve();
        return;
      }
      let detail;
      try {
        detail = JSON.parse(request.responseText).error;
      } catch {
        /* Non-JSON error from a gateway. */
      }
      if (request.status === 401) setSession(null);
      reject(
        new ApiError(
          detail || "El servicio rechazó el archivo (" + request.status + ").",
          request.status,
        ),
      );
    };
    request.send(file);
  });
}
export async function sha256(file) {
  if (!crypto.subtle)
    throw new ApiError(
      "La comprobación de integridad requiere HTTPS o localhost.",
    );
  const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

let turnstileLoader;
export function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!turnstileLoader)
    turnstileLoader = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const fail = () => {
        clearTimeout(timer);
        turnstileLoader = null;
        script.remove();
        reject(new Error("No se pudo cargar la verificación de Cloudflare."));
      };
      const timer = setTimeout(fail, 20000);
      script.src =
        "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onload = () => {
        clearTimeout(timer);
        window.turnstile ? resolve(window.turnstile) : fail();
      };
      script.onerror = fail;
      document.head.append(script);
    });
  return turnstileLoader;
}
