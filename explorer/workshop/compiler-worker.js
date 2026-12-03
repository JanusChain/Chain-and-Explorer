let compile = null;

function fail(error) {
  const message = error && error.message ? error.message : String(error || "The compiler did not start.");
  self.postMessage({ ok: false, error: message });
}

self.onmessage = (event) => {
  const data = event.data || {};
  if (data.type === "load") {
    try {
      importScripts(data.url);
      const module = self.Module;
      if (!module || typeof module.cwrap !== "function") {
        fail(new Error("The compiler did not start."));
        return;
      }
      compile = module.cwrap("solidity_compile", "string", ["string", "number", "number"]);
      self.postMessage({ ok: true, type: "ready" });
    } catch (error) {
      fail(error);
    }
    return;
  }
  if (!compile) {
    fail(new Error("The compiler is not ready."));
    return;
  }
  try {
    self.postMessage({ ok: true, type: "compiled", output: compile(data.input, 0, 0) });
  } catch (error) {
    fail(error);
  }
};
