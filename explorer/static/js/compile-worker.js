let handler = null;
const queue = [];

function reply(event, message) {
  const body = event.data || {};
  self.postMessage({
    id: body.id,
    ok: false,
    errors: [message],
    contracts: [],
  });
}

self.onmessage = (event) => {
  if (handler) handler(event);
  else queue.push(event);
};

fetch("/vendor/compile-engine.txt", { cache: "no-store" })
  .then((response) => {
    if (!response.ok) throw new Error("The compiler did not load.");
    return response.text();
  })
  .then((code) => {
    const deliver = self.onmessage;
    (0, eval)(code);
    handler = self.onmessage;
    self.onmessage = deliver;
    const waiting = queue.splice(0);
    for (const event of waiting) handler(event);
  })
  .catch((error) => {
    const message = error && error.message ? error.message : "The compiler did not load.";
    self.onmessage = (event) => reply(event, message);
    const waiting = queue.splice(0);
    for (const event of waiting) self.onmessage(event);
  });
