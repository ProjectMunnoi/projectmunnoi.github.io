window.YARM_CONFIG = {"apiBase":"https://yarm-community.yarm-cdfda6bf.workers.dev/api","turnstileSiteKey":"0x4AAAAAAGbbf3gfB7aTBsjl"};
if (["127.0.0.1", "localhost"].includes(location.hostname)) {
  window.YARM_CONFIG = { apiBase: "http://127.0.0.1:8787/api", turnstileSiteKey: "1x00000000000000000000AA" };
}
