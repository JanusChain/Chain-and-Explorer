(function () {
  var status = document.querySelector("[data-faucet-status]");
  var policy = document.querySelector("[data-faucet-policy]");
  var note = document.querySelector("[data-faucet-note]");
  var address = document.querySelector("[data-faucet-address]");
  var balance = document.querySelector("[data-faucet-balance]");
  var addressLine = document.querySelector("[data-faucet-address-line]");

  function show(text, bad) {
    if (!note) return;
    note.hidden = !text;
    note.textContent = text || "";
    note.classList.toggle("bad", Boolean(bad));
  }

  var SITE_KEY = "6LfXefgtAAAAAEIM41ikaR9XOdJOD411bY28pyfJ";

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

  function loadStatus() {
    return fetch("/api/faucet", { headers: { accept: "application/json" } })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (!data.ok) {
          if (status) status.textContent = data.error || "The faucet is not answering.";
          if (balance) balance.textContent = "Unavailable";
          return;
        }
        if (balance) {
          balance.textContent = data.balanceJanus == null
            ? "Unavailable"
            : data.balanceJanus + " JANUS";
        }
        if (addressLine && data.address) addressLine.textContent = data.address;
        var balanceNumber = Number(data.balanceJanus);
        var transferNumber = Number(data.transferJanus);
        var empty = !data.demo && Number.isFinite(balanceNumber) && Number.isFinite(transferNumber) && balanceNumber < transferNumber;
        if (status) {
          status.textContent = data.demo
            ? "This is the sample chain. Claims are off."
            : empty
              ? "The faucet is empty. It needs more test coins before it can pay."
              : "The faucet can pay while this balance covers the claim.";
        }
        if (policy) {
          policy.textContent =
            "Test coins: " + data.transferJanus + " JANUS, once per address every 24 hours. " +
            "At most " + data.dailyCap + " claims a day. " +
            "The faucet does not pay a validator stake.";
        }
      })
      .catch(function () {
        if (status) status.textContent = "The faucet is not answering.";
        if (balance) balance.textContent = "Unavailable";
      });
  }

  loadStatus();

  function claim(kind) {
    var value = address ? address.value.trim() : "";
    show("Checking you are a person.", false);
    captchaToken("faucet").then(function (token) {
      show("Sending the claim.", false);
      return fetch("/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: value, kind: kind, captcha: token }),
      });
    }).then(function (res) {
      if (!res) return null;
      return res.json();
    }).then(function (data) {
      if (!data) return;
      if (!data.ok) {
        show(data.error || "The claim did not go through.", true);
        return;
      }
      show("Paid " + data.amount + " JANUS to " + data.address + ". Transaction " + data.hash, false);
      loadStatus();
    }).catch(function (error) {
      show(error && error.message ? error.message : "The faucet did not answer.", true);
    });
  }

  var transfer = document.querySelector("[data-faucet-transfer]");
  if (transfer) transfer.addEventListener("click", function () { claim("transfer"); });
})();
