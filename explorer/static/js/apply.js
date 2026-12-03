(function () {
  var note = document.querySelector("[data-apply-note-out]");
  var status = document.querySelector("[data-apply-status]");
  var SITE_KEY = "6LfXefgtAAAAAEIM41ikaR9XOdJOD411bY28pyfJ";

  function show(text, bad) {
    if (!note) return;
    note.hidden = !text;
    note.textContent = text || "";
    note.classList.toggle("bad", Boolean(bad));
  }

  function captchaToken(action) {
    return new Promise(function (resolve, reject) {
      if (!window.grecaptcha || typeof window.grecaptcha.execute !== "function") {
        resolve("local");
        return;
      }
      window.grecaptcha.ready(function () {
        window.grecaptcha.execute(SITE_KEY, { action: action }).then(resolve, function () {
          reject(new Error("The person check did not complete. Try again."));
        });
      });
    });
  }

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        try {
          resolve(JSON.parse(String(reader.result || "")));
        } catch (error) {
          reject(new Error("That file is not the public deposit JSON."));
        }
      };
      reader.onerror = function () { reject(new Error("The file could not be read.")); };
      reader.readAsText(file);
    });
  }

  var form = document.querySelector("[data-apply]");
  if (form) form.addEventListener("submit", function (event) {
    event.preventDefault();
    var address = document.querySelector("[data-apply-address]");
    var runner = document.querySelector("[data-apply-runner]");
    var text = document.querySelector("[data-apply-note]");
    var file = document.querySelector("[data-apply-file]");
    var chosen = file && file.files ? file.files[0] : null;
    if (!chosen) {
      show("Choose the public deposit file.", true);
      return;
    }
    show("Reading the deposit file.", false);
    readFile(chosen).then(function (deposit) {
      show("Checking you are a person.", false);
      return captchaToken("apply").then(function (token) {
        return fetch("/api/apply", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            address: address ? address.value.trim() : "",
            runner: runner ? runner.value : "",
            note: text ? text.value : "",
            deposit: deposit,
            captcha: token,
          }),
        });
      });
    }).then(function (res) { return res.json(); }).then(function (data) {
      if (!data.ok) {
        show(data.error || "The application was not saved.", true);
        return;
      }
      show("Application " + data.id + " is pending. Approval pays the spending address.", false);
    }).catch(function (error) {
      show(error && error.message ? error.message : "The application was not saved.", true);
    });
  });

  var lookup = document.querySelector("[data-apply-status-form]");
  if (lookup) lookup.addEventListener("submit", function (event) {
    event.preventDefault();
    var input = document.querySelector("[data-apply-status-address]");
    var value = input ? input.value.trim() : "";
    if (status) status.textContent = "Checking.";
    fetch("/api/application?address=" + encodeURIComponent(value))
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (!status) return;
        if (!data.ok) {
          status.textContent = data.error || "That address could not be checked.";
          return;
        }
        if (!data.application) {
          status.textContent = "No application for that address.";
          return;
        }
        var name = data.application.status;
        var line = "Status: " + name + ".";
        if (name === "approved" || name === "paid") {
          line = "Approved. Open the wallet for this address and choose Deposit. You pay 40,000 JANUS yourself. Leave at least 20 JANUS in the wallet.";
        } else if (name === "rejected") {
          line = "Rejected. This address cannot deposit.";
        } else if (name === "pending") {
          line = "Waiting for a yes or no. Nothing is sent either way.";
        }
        status.textContent = line;
      })
      .catch(function () {
        if (status) status.textContent = "The explorer did not answer.";
      });
  });
})();
