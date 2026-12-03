(function () {
  var ADMIN = "0x4526505298ca44ffbc95df617a72786c37e41d74";
  var login = document.querySelector("[data-admin-login]");
  var desk = document.querySelector("[data-admin-desk]");
  var loginNote = document.querySelector("[data-admin-login-note]");
  var note = document.querySelector("[data-admin-note]");
  var table = document.querySelector("[data-admin-table]");
  var picker = document.querySelector("[data-wallet-picker]");
  var found = [];

  function showLogin(text, bad) {
    if (!loginNote) return;
    loginNote.hidden = !text;
    loginNote.textContent = text || "";
    loginNote.classList.toggle("bad", Boolean(bad));
  }

  function show(text, bad) {
    if (!note) return;
    note.hidden = !text;
    note.textContent = text || "";
    note.classList.toggle("bad", Boolean(bad));
  }

  function signedIn(yes) {
    if (login) login.hidden = yes;
    if (desk) desk.hidden = !yes;
  }

  function remember(detail) {
    if (!detail || !detail.provider || !detail.info) return;
    if (found.some(function (item) { return item.info.uuid === detail.info.uuid; })) return;
    found.push(detail);
    paintWallets();
  }

  window.addEventListener("eip6963:announceProvider", function (event) {
    remember(event.detail);
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  if (window.ethereum) {
    remember({
      info: { uuid: "injected", name: window.ethereum.isMetaMask ? "MetaMask" : "Browser wallet", icon: "" },
      provider: window.ethereum,
    });
  }
  setTimeout(paintWallets, 400);

  function paintWallets() {
    if (!picker) return;
    picker.replaceChildren();
    if (!found.length) {
      var empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "No wallet extension was found in this browser.";
      picker.appendChild(empty);
      return;
    }
    found.forEach(function (detail) {
      var button = document.createElement("button");
      button.className = "btn";
      button.type = "button";
      button.textContent = detail.info.name || "Wallet";
      button.addEventListener("click", function () { connect(detail.provider, button); });
      picker.appendChild(button);
    });
  }

  function cell(text) {
    var item = document.createElement("td");
    item.textContent = text == null ? "" : String(text);
    return item;
  }

  function render(rows) {
    if (!table) return;
    table.replaceChildren();
    if (!rows.length) {
      var empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "No applications yet.";
      table.appendChild(empty);
      return;
    }
    var grid = document.createElement("table");
    var head = document.createElement("tr");
    ["Id", "Address", "Runner", "Status", "Note", "Public key", ""].forEach(function (label) {
      var item = document.createElement("th");
      item.textContent = label;
      head.appendChild(item);
    });
    grid.appendChild(head);
    rows.forEach(function (row) {
      var line = document.createElement("tr");
      [row.id, row.address, row.runner, row.status, row.note || "", row.pubkey || ""].forEach(function (value) {
        line.appendChild(cell(value));
      });
      var actions = document.createElement("td");
      if (row.status === "pending") {
        ["approve", "reject"].forEach(function (action) {
          var button = document.createElement("button");
          button.className = "btn";
          button.type = "button";
          button.textContent = action === "approve" ? "Approve" : "Reject";
          button.addEventListener("click", function () { decide(row.id, action); });
          actions.appendChild(button);
        });
      }
      line.appendChild(actions);
      grid.appendChild(line);
    });
    table.appendChild(grid);
  }

  function load() {
    return fetch("/api/admin/applications", { headers: { accept: "application/json" } })
      .then(function (res) { return res.json().then(function (data) { return { res: res, data: data }; }); })
      .then(function (result) {
        if (!result.res.ok || !result.data.ok) {
          signedIn(false);
          return;
        }
        signedIn(true);
        render(result.data.applications || []);
        return fetch("/api/admin/gate", { headers: { accept: "application/json" } });
      })
      .then(function (res) { return res ? res.json() : null; })
      .then(function (data) {
        if (!data || !data.ok) return;
        var state = document.querySelector("[data-admin-gate-state]");
        var message = document.querySelector("[data-admin-message]");
        if (state) state.textContent = data.closed ? "The public site is closed." : "The public site is open.";
        if (message && document.activeElement !== message) message.value = data.message || "";
      })
      .catch(function () {
        show("The desk did not answer.", true);
      });
  }

  function connect(provider, button) {
    showLogin("Waiting for the wallet.", false);
    if (button) button.disabled = true;
    provider.request({ method: "eth_requestAccounts" })
      .then(function (accounts) {
        var address = (accounts && accounts[0] ? accounts[0] : "").toLowerCase();
        if (address !== ADMIN) {
          showLogin("This wallet is not the operator.", true);
          return null;
        }
        return fetch("/api/admin/nonce", { headers: { accept: "application/json" } })
          .then(function (res) { return res.json(); })
          .then(function (data) {
            if (!data.ok) throw new Error(data.error || "The desk did not offer a sign-in.");
            return provider.request({ method: "personal_sign", params: [data.message, address] })
              .then(function (signature) {
                return fetch("/api/admin/login", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ address: address, message: data.message, signature: signature }),
                });
              });
          });
      })
      .then(function (res) { return res ? res.json() : null; })
      .then(function (data) {
        if (!data) return;
        if (!data.ok) {
          showLogin(data.error || "The wallet was not accepted.", true);
          return;
        }
        showLogin("", false);
        load();
      })
      .catch(function (error) {
        showLogin(error && error.message ? error.message : "The wallet did not connect.", true);
      })
      .then(function () {
        if (button) button.disabled = false;
      });
  }

  function saveGate(closed) {
    var message = document.querySelector("[data-admin-message]");
    show(closed ? "Closing the public site." : "Opening the public site.", false);
    fetch("/api/admin/gate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ closed: closed, message: message ? message.value : "" }),
    }).then(function (res) { return res.json(); }).then(function (data) {
      if (!data.ok) {
        show(data.error || "That switch did not save.", true);
        return;
      }
      var state = document.querySelector("[data-admin-gate-state]");
      if (state) state.textContent = data.closed ? "The public site is closed." : "The public site is open.";
      show(data.closed ? "The public site is closed." : "The public site is open.", false);
    }).catch(function () {
      show("The desk did not answer.", true);
    });
  }

  function decide(id, action) {
    show(action === "approve" ? "Approving the application." : "Rejecting the application.", false);
    fetch("/api/admin/decision", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: id, action: action }),
    }).then(function (res) { return res.json(); }).then(function (data) {
      if (!data.ok) {
        show(data.error || "That decision did not save.", true);
        return;
      }
      show(data.status === "approved" ? "Approved. Nothing was sent." : "Rejected.", false);
      load();
    }).catch(function () {
      show("The desk did not answer.", true);
    });
  }

  var openGate = document.querySelector("[data-admin-open]");
  if (openGate) openGate.addEventListener("click", function () { saveGate(false); });
  var closeGate = document.querySelector("[data-admin-close]");
  if (closeGate) closeGate.addEventListener("click", function () { saveGate(true); });
  var refresh = document.querySelector("[data-admin-refresh]");
  if (refresh) refresh.addEventListener("click", function () { load(); });
  var logout = document.querySelector("[data-admin-logout]");
  if (logout) logout.addEventListener("click", function () {
    fetch("/api/admin/logout", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
      .then(function () {
        signedIn(false);
        if (table) table.replaceChildren();
      });
  });

  load();
})();
