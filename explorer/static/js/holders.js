(function () {
  var metrics = document.querySelector("[data-holder-metrics]");
  var list = document.querySelector("[data-holders]");
  var note = document.querySelector("[data-holder-note]");
  var pager = document.querySelector("[data-holder-pager]");

  function pageNumber() {
    var params = new URLSearchParams(window.location.search);
    var page = Number(params.get("page") || "1");
    return Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
  }

  function showNote(text) {
    if (!note) return;
    note.hidden = !text;
    note.textContent = text || "";
  }

  function render(data) {
    if (metrics) {
      metrics.innerHTML = "";
      [
        [String(data.holders), "Wallets with a balance"],
        [String(data.seen), "Accounts on chain"],
      ].forEach(function (item) {
        var cell = document.createElement("div");
        cell.className = "metric";
        var strong = document.createElement("strong");
        strong.textContent = item[0];
        var span = document.createElement("span");
        span.textContent = item[1];
        cell.appendChild(strong);
        cell.appendChild(span);
        metrics.appendChild(cell);
      });
    }
    if (!list) return;
    list.innerHTML = "";
    if (!data.rows || data.rows.length === 0) {
      var empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "No address with a balance has been seen yet.";
      list.appendChild(empty);
    } else {
      var wrap = document.createElement("div");
      wrap.className = "table-wrap";
      var table = document.createElement("table");
      var head = document.createElement("thead");
      var headRow = document.createElement("tr");
      ["Address", "Balance"].forEach(function (label) {
        var cell = document.createElement("th");
        cell.textContent = label;
        headRow.appendChild(cell);
      });
      head.appendChild(headRow);
      var body = document.createElement("tbody");
      data.rows.forEach(function (row) {
        var line = document.createElement("tr");
        var address = document.createElement("td");
        var link = document.createElement("a");
        link.className = "mono";
        link.href = "/address?a=" + encodeURIComponent(row.address);
        link.textContent = row.address;
        address.appendChild(link);
        var balance = document.createElement("td");
        balance.textContent = row.balance;
        line.appendChild(address);
        line.appendChild(balance);
        body.appendChild(line);
      });
      table.appendChild(head);
      table.appendChild(body);
      wrap.appendChild(table);
      list.appendChild(wrap);
    }
    if (pager) {
      pager.innerHTML = "";
      if (data.page > 1) {
        var prev = document.createElement("a");
        prev.href = "/holders?page=" + (data.page - 1);
        prev.textContent = "Previous";
        pager.appendChild(prev);
      } else {
        pager.appendChild(document.createElement("span"));
      }
      if (data.page < data.pages) {
        var next = document.createElement("a");
        next.href = "/holders?page=" + (data.page + 1);
        next.textContent = "Next";
        pager.appendChild(next);
      }
    }
    showNote(data.note || "");
  }

  fetch("/api/holders?page=" + pageNumber(), { headers: { accept: "application/json" } })
    .then(function (res) { return res.json(); })
    .then(function (data) {
      if (!data.ok) {
        showNote(data.error || "The holder list could not be read.");
        return;
      }
      render(data);
    })
    .catch(function () {
      showNote("The holder list could not be read.");
    });
})();
