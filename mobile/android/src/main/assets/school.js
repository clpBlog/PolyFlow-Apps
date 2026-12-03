(function school(nonce, origin, path) {
  if (window !== top || location.origin !== origin) return false;

  async function file(port) {
    const limit = 20 * 1024 * 1024;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 58000);
    try {
      // Opaque responses hide the redirect URL. The app resolves that hop
      // in a dedicated school view before downloading from a file host.
      const response = await fetch(origin + path, {
        credentials: "same-origin", redirect: "manual", cache: "no-store",
        referrerPolicy: "no-referrer", signal: abort.signal
      });
      if (response.type === "opaqueredirect") return "FOLLOW";
      if (response.status === 401) return "LOGIN_REQUIRED";
      if ([403, 423].includes(response.status)) return "DENIED";
      if ([404, 410].includes(response.status)) return "NOT_FOUND";
      if (response.status >= 500) return "NETWORK";
      if (response.status !== 200 || /text\/html/i.test(response.headers.get("content-type"))) return "FILE_RESPONSE";
      if (Number(response.headers.get("content-length")) > limit) return "LIMIT";
      const reader = response.body.getReader();
      let total = 0, chunk = "";
      const size = 256 * 1024;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > limit) return "LIMIT";
        for (let i = 0; i < value.length; i += 8192) {
          chunk += String.fromCharCode(...value.subarray(i, i + 8192));
          if (chunk.length >= size) {
            port.postMessage("file:" + btoa(chunk.slice(0, size)));
            chunk = chunk.slice(size);
          }
        }
      }
      if (chunk) port.postMessage("file:" + btoa(chunk));
      return "DONE";
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }

  async function read(port) {
    let result;
    try {
      const response = await fetch(path, {
        credentials: "same-origin", redirect: "manual", cache: "no-store",
        headers: { Accept: "application/json+canvas-string-ids" }
      });
      if (!response.status || response.status === 401) result = "LOGIN_REQUIRED";
      else if (response.status === 403) result = "DENIED";
      else if (response.status === 404) result = "NOT_FOUND";
      else if (!response.ok) result = "NETWORK";
      else {
        const text = (await response.text()).trim().replace(/^while\(1\);/, "");
        result = text.startsWith("<") ? "LOGIN_REQUIRED" : JSON.stringify({
          json: JSON.parse(text), link: response.headers.get("link") || ""
        });
      }
    } catch { result = "NETWORK"; }
    port.postMessage(result);
    port.close();
  }

  function verified(url) {
    return url.origin === "https://adfs.polyu.edu.hk" && url.pathname === "/adfs/ls/" &&
      !url.username && !url.password;
  }

  function controls() {
    if (!verified(new URL(location.href))) return;
    const form = document.getElementById("loginForm");
    const user = document.getElementById("userNameInput");
    const pass = document.getElementById("passwordInput");
    const button = document.getElementById("submitButton");
    if (!(form instanceof HTMLFormElement) || form.method !== "post" ||
        !["", "_self"].includes(form.target) || !verified(new URL(form.action))) return;
    if (![user, pass, button].every(el => el && form.contains(el) && el.getClientRects().length && !el.disabled)) return;
    if (!(user instanceof HTMLInputElement) || !(pass instanceof HTMLInputElement) ||
        user.readOnly || pass.readOnly || user.form !== form || user.name !== "UserName" ||
        !["text", "email"].includes(user.type) || pass.form !== form || pass.name !== "Password" ||
        pass.type !== "password" || pass.value || !button.matches('span[role="button"],button[type="submit"]') ||
        button.matches("[formaction],[formmethod],[formtarget],[form]")) return;
    return { form, user, pass, button, action: form.action, username: user.value };
  }

  const original = path ? null : controls();
  if (!path && !original) return false;
  function receive(event) {
    if (event.data !== nonce || event.ports.length !== 1) return;
    window.removeEventListener("message", receive);
    const port = event.ports[0];
    if (path.startsWith("/api/")) { read(port); return; }
    if (path) {
      file(port).catch(() => "NETWORK").then(result => { port.postMessage(result); port.close(); });
      return;
    }
    const close = () => { port.onmessage = null; port.close(); };
    window.addEventListener("pagehide", close, { once: true });
    port.onmessage = ({data}) => {
      close();
      window.removeEventListener("pagehide", close);
      const current = controls();
      if (!current || document.hidden || Object.keys(original).some(key => original[key] !== current[key])) return;
      const fields = JSON.parse(data);
      current.user.value = fields.netid;
      current.pass.value = fields.password;
      // The native dialog authorizes one submission. All further pages,
      // including additional verification, require the student's input.
      current.button.click();
    };
    port.postMessage("READY");
  }
  window.addEventListener("message", receive);
  return true;
})
