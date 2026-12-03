(function () {
  var themeButton = document.querySelector("[data-theme-toggle]");
  function paintTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("janus-theme", theme); } catch (e) {}
    if (themeButton) themeButton.setAttribute("aria-label", theme === "light" ? "Switch to dark" : "Switch to light");
  }
  if (themeButton) {
    paintTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");
    themeButton.addEventListener("click", function () {
      paintTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
    });
  }

  var toggle = document.querySelector("[data-nav-toggle]");
  var pill = document.querySelector("[data-nav-pill]");
  function setMenu(open) {
    if (!pill) return;
    pill.classList.toggle("is-open", open);
    document.body.classList.toggle("nav-open", open);
    if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
  }
  if (toggle && pill) {
    toggle.addEventListener("click", function () {
      setMenu(!pill.classList.contains("is-open"));
    });
  }
  var scrim = document.querySelector("[data-nav-scrim]");
  if (scrim) scrim.addEventListener("click", function () { setMenu(false); });

  document.querySelectorAll("[data-search]").forEach(function (form) {
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var input = form.querySelector("input");
      var q = input ? input.value.trim() : "";
      api("/api/search?q=" + encodeURIComponent(q)).then(function (data) {
        if (data.ok && data.href) {
          window.location.href = data.href;
          return;
        }
        showError(data.error || "No match.");
      });
    });
  });

  var page = document.body.getAttribute("data-page");
  if (page === "home") loadHome();
  if (page === "block") loadBlock();
  if (page === "tx") loadTx();
  if (page === "address") loadAddress();
  if (page === "validators") loadValidators();

  function api(path) {
    return fetch(path, { headers: { accept: "application/json" } })
      .then(function (res) { return res.json(); })
      .catch(function () {
        return { ok: false, error: "The explorer process did not answer." };
      });
  }

  function showError(message) {
    var node = document.querySelector("[data-error]");
    if (!node) return;
    node.hidden = !message;
    node.textContent = message || "";
  }

  function showBanner(message) {
    var node = document.querySelector("[data-banner]");
    if (!node) return;
    node.hidden = !message;
    node.textContent = message || "";
  }

  function el(tag, className) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function link(href, text, title) {
    var node = el("a", "mono");
    node.href = href;
    node.textContent = text;
    if (title) node.title = title;
    return node;
  }

  function short(value) {
    if (!value) return "—";
    if (value.length < 16) return value;
    return value.slice(0, 8) + "…" + value.slice(-4);
  }

  function age(unix) {
    if (!unix) return "";
    var seconds = Math.max(0, Math.floor(Date.now() / 1000 - unix));
    if (seconds < 60) return seconds + "s ago";
    var minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + "m ago";
    var hours = Math.floor(minutes / 60);
    if (hours < 48) return hours + "h ago";
    return Math.floor(hours / 24) + "d ago";
  }

  function metrics(items) {
    var host = document.querySelector("[data-metrics]");
    if (!host) return;
    host.textContent = "";
    items.forEach(function (item) {
      var card = el("article", "metric");
      var strong = el("strong");
      strong.textContent = item.value;
      var span = el("span");
      span.textContent = item.label;
      card.append(strong, span);
      host.append(card);
    });
  }

  function table(headers, rows) {
    var wrap = el("div", "table-wrap");
    var grid = el("table");
    var head = el("thead");
    var headRow = el("tr");
    headers.forEach(function (header) {
      var cell = el("th");
      cell.textContent = header;
      headRow.append(cell);
    });
    head.append(headRow);
    var body = el("tbody");
    rows.forEach(function (row) {
      var line = el("tr");
      row.forEach(function (cell) {
        var td = el("td");
        if (cell instanceof Node) td.append(cell);
        else td.textContent = cell;
        line.append(td);
      });
      body.append(line);
    });
    grid.append(head, body);
    wrap.append(grid);
    return wrap;
  }

  function kv(pairs) {
    var host = document.querySelector("[data-kv]");
    if (!host) return;
    host.textContent = "";
    var list = el("div", "kv");
    pairs.forEach(function (pair) {
      if (!pair) return;
      var key = el("div", "k");
      key.textContent = pair[0];
      var value = el("div", "v");
      if (pair[2]) value.append(pair[2]);
      else {
        value.textContent = pair[1];
        if (pair[3]) value.classList.add("mono");
      }
      list.append(key, value);
    });
    host.append(list);
  }

  function notesFrom(status) {
    var parts = [];
    if (status.demo) {
      parts.push("Sample chain, so you can see the pages. The private net is the node on the VPS. This window is not that node.");
    }
    if (status.chainNote) parts.push(status.chainNote);
    if (status.rhythmNote) parts.push(status.rhythmNote);
    if (status.lag) parts.push(status.lag);
    if (status.lastError) parts.push(status.lastError);
    return parts.join(" ");
  }

  function loadHome() {
    var params = new URLSearchParams(window.location.search);
    var before = params.get("before");
    api("/api/status").then(function (status) {
      if (!status.ok) {
        showError(status.error);
        metrics([
          { value: "—", label: "Head" },
          { value: "—", label: "Chain" },
          { value: "—", label: "Slot" },
          { value: "—", label: "Base fee" },
          { value: "—", label: "Indexed" }
        ]);
        return;
      }
      showError("");
      showBanner(notesFrom(status));
      var slot = status.beacon && status.beacon.headSlot ? status.beacon.headSlot : "—";
      var epoch = status.beacon && status.beacon.headEpoch ? status.beacon.headEpoch : "";
      metrics([
        { value: String(status.head), label: "Head block" },
        { value: String(status.chainId), label: "Chain id" },
        { value: slot, label: epoch ? "Slot · epoch " + epoch : "Slot" },
        { value: status.baseFee || "—", label: "Base fee" },
        { value: status.indexed < 0 ? "—" : String(status.indexed), label: "Indexed" }
      ]);
    });
    var path = "/api/blocks?limit=20" + (before ? "&before=" + encodeURIComponent(before) : "");
    api(path).then(function (data) {
      var host = document.querySelector("[data-blocks]");
      if (!host) return;
      host.textContent = "";
      if (!data.ok) {
        showError(data.error);
        return;
      }
      if (!data.blocks.length) {
        var empty = el("p", "empty");
        empty.textContent = "No blocks stored yet. If the node just started, give it a moment.";
        host.append(empty);
        return;
      }
      host.append(table(
        ["Block", "When", "Txs", "Fee recipient", "Burned"],
        data.blocks.map(function (block) {
          return [
            link("/block?id=" + block.number, String(block.number)),
            age(block.timestamp) || block.time,
            String(block.txCount),
            block.feeRecipient
              ? link("/address?a=" + encodeURIComponent(block.feeRecipient), short(block.feeRecipient), block.feeRecipient)
              : "—",
            block.burned
          ];
        })
      ));
      var pager = el("div", "pager");
      if (before) pager.append(link("/", "Latest"));
      var oldest = data.blocks[data.blocks.length - 1];
      if (oldest && oldest.number > 0) {
        pager.append(link("/?before=" + oldest.number, "Older blocks"));
      }
      if (pager.childNodes.length) host.append(pager);
    });
  }

  function loadBlock() {
    var id = new URLSearchParams(window.location.search).get("id") || "";
    if (!id) {
      showError("Missing a block number or hash.");
      return;
    }
    api("/api/block?id=" + encodeURIComponent(id)).then(function (data) {
      if (!data.ok) {
        showError(data.error);
        return;
      }
      var block = data.block;
      document.title = "Block " + block.number + " — Janus";
      var title = document.querySelector("[data-title]");
      if (title) title.textContent = "Block " + block.number;
      var crumb = document.querySelector("[data-crumb]");
      if (crumb) crumb.textContent = "Block " + block.number;
      kv([
        ["When", (age(block.timestamp) ? age(block.timestamp) + " · " : "") + block.time],
        ["Hash", block.hash, null, true],
        ["Parent", null, block.parentNumber === null
          ? textNode(block.parentHash)
          : link("/block?id=" + block.parentNumber, block.parentHash)],
        ["Next", null, block.nextNumber === null
          ? textNode("This is the head.")
          : link("/block?id=" + block.nextNumber, "Block " + block.nextNumber)],
        ["Fee recipient", null, block.feeRecipient
          ? link("/address?a=" + encodeURIComponent(block.feeRecipient), block.feeRecipient)
          : textNode("—")],
        ["Gas", block.gasUsed.toLocaleString() + " of " + block.gasLimit.toLocaleString()],
        ["Base fee", block.baseFee],
        ["Burned", block.burned],
        ["Size", block.size ? block.size.toLocaleString() + " bytes" : "—"]
      ]);
      var host = document.querySelector("[data-txs]");
      host.textContent = "";
      if (!block.transactions.length) {
        var empty = el("p", "empty");
        empty.textContent = "No transactions. On proof of stake that is a normal block. The turn still happened.";
        host.append(empty);
        return;
      }
      host.append(table(
        ["#", "Hash", "From", "To", "Value"],
        block.transactions.map(function (tx) {
          return [
            String(tx.index),
            link("/tx?hash=" + tx.hash, short(tx.hash), tx.hash),
            party(tx.from),
            tx.creates ? textNode("new contract") : party(tx.to),
            tx.value
          ];
        })
      ));
    });
  }

  function loadTx() {
    var hash = new URLSearchParams(window.location.search).get("hash") || "";
    if (!hash) {
      showError("Missing a transaction hash.");
      return;
    }
    api("/api/tx?hash=" + encodeURIComponent(hash)).then(function (data) {
      if (!data.ok) {
        showError(data.error);
        return;
      }
      var tx = data.tx;
      document.title = "Transaction — Janus";
      var title = document.querySelector("[data-title]");
      if (title) title.textContent = "Transaction";
      var receipt = tx.receipt;
      kv([
        ["Hash", tx.hash, null, true],
        ["Block", null, tx.blockNumber >= 0
          ? link("/block?id=" + tx.blockNumber, "Block " + tx.blockNumber)
          : textNode("Not in a block yet.")],
        ["From", null, party(tx.from)],
        ["To", null, tx.creates ? textNode("Contract creation") : party(tx.to)],
        ["Value", tx.value],
        ["Nonce", String(tx.nonce)],
        ["Type", tx.type],
        ["Gas limit", tx.gas.toLocaleString()],
        ["Gas price", tx.gasPrice || "—"],
        ["Max fee", tx.maxFee || "—"],
        ["Priority fee cap", tx.tip || "—"],
        ["Calldata", tx.inputBytes ? tx.inputBytes + " bytes" : "None"],
        ["Result", receipt ? receipt.status : "No receipt yet"],
        ["Gas used", receipt ? receipt.gasUsed.toLocaleString() : "—"],
        ["Effective price", receipt && receipt.effectiveGasPrice ? receipt.effectiveGasPrice : "—"],
        ["Gas paid", receipt && receipt.burned ? receipt.burned : "—"],
        ["Created", null, receipt && receipt.contractAddress
          ? link("/address?a=" + encodeURIComponent(receipt.contractAddress), receipt.contractAddress)
          : textNode("—")],
        ["Signature", tx.signatureNote || (tx.signatureBytes ? tx.signatureBytes + " bytes" : "The node did not return one.")],
        ["Public key", tx.publicKeyNote || (tx.publicKeyBytes ? tx.publicKeyBytes + " bytes" : "The node did not return one.")]
      ]);
      var extra = document.querySelector("[data-extra]");
      extra.textContent = "";
      if (tx.inputBytes) {
        var pre = el("p", "mono");
        pre.textContent = tx.inputPreview;
        extra.append(pre);
      }
      if (receipt && receipt.logs && receipt.logs.length) {
        extra.append(table(
          ["Log address", "First topic", "Data"],
          receipt.logs.map(function (item) {
            return [
              item.address ? link("/address?a=" + encodeURIComponent(item.address), short(item.address), item.address) : "—",
              item.topic0 ? short(item.topic0) : "—",
              item.dataBytes + " bytes"
            ];
          })
        ));
      }
      if (tx.chainId && tx.chainId !== 36530) {
        showBanner("This transaction names chain " + tx.chainId + ". This explorer is for chain 36530.");
      }
    });
  }

  function loadAddress() {
    var raw = new URLSearchParams(window.location.search).get("a") || "";
    if (!raw) {
      showError("Missing an address.");
      return;
    }
    api("/api/address?a=" + encodeURIComponent(raw)).then(function (data) {
      if (!data.ok) {
        showError(data.error);
        return;
      }
      var account = data.account;
      document.title = short(account.address) + " — Janus";
      var title = document.querySelector("[data-title]");
      if (title) {
        title.textContent = short(account.address);
        title.title = account.address;
      }
      kv([
        ["Address", account.address, null, true],
        ["Balance", account.balance],
        ["Nonce", String(account.nonce)],
        ["Code", account.codeBytes
          ? account.codeBytes + " bytes of code at this address."
          : "None. This is an account."]
      ]);
      var host = document.querySelector("[data-txs]");
      host.textContent = "";
      if (account.indexedThrough >= 0) {
        showBanner("History below is from blocks read through " + account.indexedThrough + ". Balance and nonce are live.");
      }
      if (!account.transactions.length) {
        var empty = el("p", "empty");
        empty.textContent = "No transactions in the blocks read so far.";
        host.append(empty);
        return;
      }
      host.append(table(
        ["Block", "Hash", "From", "To", "Value"],
        account.transactions.map(function (tx) {
          return [
            link("/block?id=" + tx.blockNumber, String(tx.blockNumber)),
            link("/tx?hash=" + tx.hash, short(tx.hash), tx.hash),
            party(tx.from),
            party(tx.to),
            tx.value
          ];
        })
      ));
    });
  }

  function loadValidators() {
    api("/api/status").then(function (status) {
      if (!status.ok) return;
      showBanner(notesFrom(status));
    });
    api("/api/validators").then(function (data) {
      if (!data.ok) {
        showError(data.error);
        return;
      }
      if (!data.available) {
        showError(data.error || "The beacon gateway did not answer.");
      } else {
        showError("");
      }
      var head = data.head || {};
      metrics([
        { value: head.headSlot || "—", label: "Head slot" },
        { value: head.headEpoch || "—", label: "Head epoch" },
        { value: head.finalizedEpoch || "—", label: "Finalized epoch" },
        { value: head.finalizedSlot || "—", label: "Finalized slot" },
        { value: String((data.validators || []).length), label: "Listed" }
      ]);
      var host = document.querySelector("[data-validators]");
      if (!host) return;
      host.textContent = "";
      if (!data.validators || !data.validators.length) {
        var empty = el("p", "empty");
        empty.textContent = data.available
          ? "The beacon answered, and it listed nobody."
          : "No validator list until the beacon gateway answers on this machine.";
        host.append(empty);
        return;
      }
      host.append(table(
        ["Index", "Status", "Stake", "Public key", "Activated", "Exit"],
        data.validators.map(function (item) {
          var key = el("div");
          var line = el("div", "mono");
          line.textContent = item.publicKeyBytes
            ? item.publicKeyBytes.toLocaleString() + " bytes"
            : "—";
          key.append(line);
          if (item.publicKeyNote) {
            var note = el("div");
            note.textContent = item.publicKeyNote;
            key.append(note);
          }
          return [
            item.index,
            item.status,
            item.stake,
            key,
            item.activationEpoch,
            item.exitEpoch
          ];
        })
      ));
    });
  }

  function party(address) {
    if (!address) return textNode("—");
    return link("/address?a=" + encodeURIComponent(address), short(address), address);
  }

  function textNode(value) {
    return document.createTextNode(value);
  }
})();
