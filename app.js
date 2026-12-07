(function () {
  "use strict";

  const LEGACY_STORAGE_KEY = "application-tracker-v1";
  const statuses = ["Applied", "Process started", "Rejected", "Offer"];
  const overviewCompanyColumns = [
    { key: "name", label: "Company" },
    { key: "poc", label: "POC" },
    { key: "posting", label: "Posting" },
    { key: "location", label: "Location" },
    { key: "salary", label: "Salary" },
    { key: "nextCall", label: "Next call" }
  ];
  const companyColumns = [
    ...overviewCompanyColumns.slice(0, 5),
    { key: "recruiterCall", label: "Recruiter Call" },
    { key: "hrNotes", label: "HR Notes" },
    { key: "technicalScreen", label: "Technical Screen" },
    { key: "onSite", label: "OnSite" },
    { key: "finalRound", label: "Final Round" }
  ];
  const editableCompanyFields = new Set([
    ...overviewCompanyColumns.map(({ key }) => key),
    "postingUrl", "recruiterCall", "hrNotes", "technicalScreen", "onSite", "finalRound"
  ]);
  const defaultState = {
    applications: [],
    companies: [],
    referrals: [],
    pending: [],
    baseline: { applied: 0, rejected: 0, process: 0, awaiting: 0 },
    manualCounts: { applied: 0, rejected: 0, process: 0 }
  };
  let state = normalizeState(defaultState);
  let toastTimer;
  let saveQueue = Promise.resolve();

  function normalizeState(saved) {
    if (!saved || typeof saved !== "object") {
      return {
        applications: [],
        companies: [],
        referrals: [],
        pending: [],
        baseline: { ...defaultState.baseline },
        manualCounts: { ...defaultState.manualCounts }
      };
    }
    return {
      applications: Array.isArray(saved.applications) ? saved.applications : [],
      companies: Array.isArray(saved.companies) ? saved.companies : [],
      referrals: Array.isArray(saved.referrals) ? saved.referrals : [],
      pending: Array.isArray(saved.pending) ? saved.pending : [],
      baseline: {
        applied: Number(saved.baseline && saved.baseline.applied) || 0,
        rejected: Number(saved.baseline && saved.baseline.rejected) || 0,
        process: Number(saved.baseline && saved.baseline.process) || 0,
        awaiting: Number.isFinite(Number(saved.baseline && saved.baseline.awaiting))
          ? Number(saved.baseline.awaiting)
          : Math.max(0,
            (Number(saved.baseline && saved.baseline.applied) || 0) -
            (Number(saved.baseline && saved.baseline.rejected) || 0) -
            (Number(saved.baseline && saved.baseline.process) || 0))
      },
      manualCounts: {
        applied: Number(saved.manualCounts && saved.manualCounts.applied) || 0,
        rejected: Number(saved.manualCounts && saved.manualCounts.rejected) || 0,
        process: Number(saved.manualCounts && saved.manualCounts.process) || 0
      }
    };
  }

  function saveState() {
    const snapshot = JSON.stringify(state, null, 2);
    const currentSave = saveQueue.then(async () => {
      const response = await fetch("/api/state", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: snapshot
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not save local data.");
      return true;
    });
    saveQueue = currentSave.catch((error) => {
      console.error("Could not save application data.", error);
      showToast(`Could not save local JSON file: ${error.message}`);
      return false;
    });
    return saveQueue;
  }

  async function initialize() {
    try {
      const response = await fetch("/api/state", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not load saved application data.");

      if (result.exists) {
        state = normalizeState(result.state);
        if (!Object.hasOwn(result.state.baseline || {}, "awaiting")) await saveState();
      } else {
        const legacyData = localStorage.getItem(LEGACY_STORAGE_KEY);
        state = legacyData ? normalizeState(JSON.parse(legacyData)) : normalizeState(result.state);
        if (await saveState() && legacyData) localStorage.removeItem(LEGACY_STORAGE_KEY);
      }
      render();
    } catch (error) {
      console.error("Could not load application data.", error);
      showToast(`Could not load local JSON file: ${error.message}`);
      render();
    }
  }

  function id() {
    return globalThis.crypto && typeof globalThis.crypto.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }

  function clean(value) {
    return String(value || "").trim();
  }

  function initials(name) {
    return clean(name).split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("");
  }

  function normalizedCompany(name) {
    return clean(name).toLocaleLowerCase();
  }

  function ensureCompany(name, website) {
    const companyName = clean(name);
    if (!companyName) return;
    const company = state.companies.find((entry) => normalizedCompany(entry.name) === normalizedCompany(companyName));
    if (company) {
      if (website && !company.website) company.website = website;
      return;
    }
    state.companies.push({ id: id(), name: companyName, website: clean(website), createdAt: new Date().toISOString() });
  }

  function mergeImportedRows(collection, rows, key, includeCompany = false) {
    rows.forEach((row) => {
      const current = collection.find((entry) =>
        normalizedCompany(entry[key]) === normalizedCompany(row[key]) &&
        (!includeCompany || normalizedCompany(entry.company) === normalizedCompany(row.company))
      );
      if (current) Object.assign(current, row, { id: current.id });
      else collection.push({ id: id(), ...row });
    });
  }

  function addReferral(name, company, contact) {
    const referralName = clean(name);
    if (!referralName) return;
    const duplicate = state.referrals.some((entry) =>
      entry.name.toLocaleLowerCase() === referralName.toLocaleLowerCase() &&
      normalizedCompany(entry.company) === normalizedCompany(company)
    );
    if (!duplicate) {
      state.referrals.push({ id: id(), name: referralName, company: clean(company), contact: clean(contact), createdAt: new Date().toISOString() });
    }
  }

  function statusClass(status) {
    if (status === "Process started") return "process";
    if (status === "Rejected") return "rejected";
    if (status === "Offer") return "offer";
    if (status === "Pending") return "pending";
    return "applied";
  }

  function badge(status) {
    return `<span class="badge badge-${statusClass(status)}">${escapeHtml(status)}</span>`;
  }

  function formatDate(value) {
    if (!value) return "—";
    const parsed = new Date(`${value}T00:00:00`);
    return Number.isNaN(parsed.getTime()) ? escapeHtml(value) : parsed.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  }

  function emptyState(title, message) {
    return `<div class="table-empty"><strong>${escapeHtml(title)}</strong>${escapeHtml(message)}</div>`;
  }

  function companyCell(application) {
    return `<div class="company-cell"><span class="company-avatar">${escapeHtml(initials(application.company))}</span><span>${escapeHtml(application.company)}${application.role ? `<span class="cell-subtitle">${escapeHtml(application.role)}</span>` : ""}</span></div>`;
  }

  function companyInput(company, field, label, extraClass = "") {
    return `<input class="company-edit-input ${extraClass}" type="text" data-company-id="${escapeHtml(company.id)}" data-company-field="${field}" value="${escapeHtml(company[field] || "")}" placeholder="—" aria-label="${escapeHtml(label)} for ${escapeHtml(company.name)}" maxlength="1000">`;
  }

  function postingCell(company) {
    const url = clean(company.postingUrl);
    const safeUrl = /^https?:\/\//i.test(url) ? url : "";
    return `<div class="company-posting-cell"><div class="company-posting-row">${companyInput(company, "posting", "Posting title")}${safeUrl ? `<a class="company-posting-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noreferrer" aria-label="Open ${escapeHtml(company.posting || "posting")}">↗</a>` : ""}</div>${companyInput(company, "postingUrl", "Posting URL", "company-posting-url")}</div>`;
  }

  function companyTable(companies, columns, showDelete) {
    if (!companies.length) return emptyState("No companies saved yet", "Add a company to start tracking its role and interview details.");
    const tableClass = columns === overviewCompanyColumns ? "overview-company-table" : "full-company-table";
    return `<table class="data-table editable-company-table ${tableClass}"><thead><tr>${columns.map(({ label }) => `<th>${label}</th>`).join("")}</tr></thead><tbody>${companies.map((company) => `
      <tr>${columns.map(({ key, label }) => {
        if (key === "name" && showDelete) {
          return `<td><div class="company-name-edit">${companyInput(company, key, label)}<button class="danger-action" data-delete="company" data-id="${escapeHtml(company.id)}" aria-label="Remove ${escapeHtml(company.name)}">×</button></div></td>`;
        }
        return `<td>${key === "posting" ? postingCell(company) : companyInput(company, key, label)}</td>`;
      }).join("")}</tr>`).join("")}</tbody></table>`;
  }

  function nextCallTimestamp(value) {
    const text = clean(value);
    if (!text) return null;
    const dateMatch = text.match(/\b(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?)/);
    if (!dateMatch) {
      const timestamp = Date.parse(text);
      return Number.isNaN(timestamp) ? null : timestamp;
    }

    const rawYear = dateMatch[1] || dateMatch[6];
    const parsedYear = Number(rawYear);
    const year = rawYear ? (parsedYear < 100 ? 2000 + parsedYear : parsedYear) : new Date().getFullYear();
    const month = Number(dateMatch[2] || dateMatch[4]);
    const day = Number(dateMatch[3] || dateMatch[5]);
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
    return date.getTime();
  }

  function compareNextCall(first, second) {
    const firstValue = clean(first.nextCall);
    const secondValue = clean(second.nextCall);
    if (!firstValue || !secondValue) return firstValue ? -1 : secondValue ? 1 : first.name.localeCompare(second.name);

    const firstTime = nextCallTimestamp(firstValue);
    const secondTime = nextCallTimestamp(secondValue);
    if (firstTime !== null && secondTime !== null) return firstTime - secondTime;
    if (firstTime !== null && secondTime === null) return -1;
    if (firstTime === null && secondTime !== null) return 1;
    return firstValue.localeCompare(secondValue, undefined, { numeric: true, sensitivity: "base" }) ||
      first.name.localeCompare(second.name);
  }

  function applicationRows(applications, includeActions) {
    if (!applications.length) return emptyState("Nothing here yet", "Add an application or import your spreadsheet to get started.");
    return `<table class="data-table"><thead><tr><th>Company / role</th><th>Status</th><th>Date</th>${includeActions ? "<th>Quick update</th>" : ""}</tr></thead><tbody>${applications.map((application) => `
      <tr>
        <td>${companyCell(application)}</td>
        <td>${badge(application.status)}</td>
        <td>${formatDate(application.date)}</td>
        ${includeActions ? `<td><div class="quick-actions">${statuses.map((status) => `<button class="quick-action" data-set-status="${escapeHtml(application.id)}" data-status="${escapeHtml(status)}" aria-label="Set ${escapeHtml(application.company)} to ${escapeHtml(status)}">${status === "Process started" ? "Process" : status}</button>`).join("")}</div></td>` : ""}
      </tr>`).join("")}</tbody></table>`;
  }

  function applicationSort(a, b) {
    return String(b.date || b.createdAt || "").localeCompare(String(a.date || a.createdAt || ""));
  }

  function renderOverview() {
    const applied = state.baseline.applied + state.applications.length + state.manualCounts.applied;
    const process = state.baseline.process + state.applications.filter((application) => application.status === "Process started").length + state.manualCounts.process;
    const rejected = state.baseline.rejected + state.applications.filter((application) => application.status === "Rejected").length + state.manualCounts.rejected;
    document.getElementById("count-applied").textContent = applied;
    document.getElementById("count-process").textContent = process;
    document.getElementById("count-rejected").textContent = rejected;
    document.getElementById("count-pending").textContent = state.pending.length;
    document.getElementById("nav-app-count").textContent = state.applications.length;
    document.getElementById("nav-pending-count").textContent = state.pending.length;

    document.getElementById("recent-applications").innerHTML = companyTable(
      [...state.companies].sort(compareNextCall), overviewCompanyColumns, false
    );

    const next = state.pending.slice(0, 4);
    document.getElementById("next-to-apply").innerHTML = next.length
      ? `<div class="next-list">${next.map((entry) => `<div class="next-item"><span class="company-avatar">${escapeHtml(initials(entry.company))}</span><div class="next-item-copy"><strong>${escapeHtml(entry.company)}</strong><span>${entry.role ? escapeHtml(entry.role) : "Application planned"}${entry.date ? ` · ${formatDate(entry.date)}` : ""}</span></div><button class="small-arrow" data-navigate="pending" aria-label="View pending applications">→</button></div>`).join("")}</div>`
      : emptyState("Your list is clear", "Add companies you want to apply to next.");

    const pipeline = [
      {
        name: "Awaiting response",
        count: Math.max(0, applied - rejected - process),
        className: ""
      },
      { name: "Process started", count: process, className: "process" },
      { name: "Rejected", count: rejected, className: "rejected" },
      { name: "Offers", count: state.applications.filter((application) => application.status === "Offer").length, className: "offer" }
    ];
    const max = Math.max(1, ...pipeline.map((item) => item.count));
    document.getElementById("pipeline-total").textContent = `${applied} total applied`;
    document.getElementById("pipeline-bars").innerHTML = pipeline.map((item) => `<div class="pipeline-item"><div class="pipeline-item-head"><span>${item.name}</span><strong>${item.count}</strong></div><div class="pipeline-track"><div class="pipeline-fill ${item.className}" style="width:${Math.max(item.count ? 8 : 0, (item.count / max) * 100)}%"></div></div></div>`).join("");
  }

  function renderApplications() {
    const query = clean(document.getElementById("application-search").value).toLocaleLowerCase();
    const applications = [...state.applications].sort(applicationSort).filter((entry) =>
      `${entry.company} ${entry.role} ${entry.status}`.toLocaleLowerCase().includes(query)
    );
    document.getElementById("application-list-count").textContent = state.applications.length;
    document.getElementById("all-applications").innerHTML = applications.length
      ? applicationRows(applications, true)
      : (state.applications.length ? emptyState("No matching applications", "Try another company or role name.") : emptyState("No applications yet", "Add an application or import your spreadsheet to get started."));
  }

  function renderCompanies() {
    const container = document.getElementById("all-companies");
    document.getElementById("company-list-count").textContent = state.companies.length;
    container.innerHTML = companyTable(state.companies, companyColumns, true);
  }

  function renderReferrals() {
    const container = document.getElementById("all-referrals");
    document.getElementById("referral-list-count").textContent = state.referrals.length;
    if (!state.referrals.length) {
      container.innerHTML = emptyState("No referrals saved yet", "Add a contact, or include one when creating an application.");
      return;
    }
    container.innerHTML = `<div class="directory-list">${[...state.referrals].sort((a, b) => a.name.localeCompare(b.name)).map((referral) => {
      const contact = clean(referral.contact);
      const contactLink = contact && /^https?:\/\//i.test(contact) ? `<a class="row-link" href="${escapeHtml(contact)}" target="_blank" rel="noreferrer">Open profile ↗</a>` : contact ? `<a class="row-link" href="mailto:${escapeHtml(contact)}">${escapeHtml(contact)}</a>` : "";
      const details = [referral.company || "Company not specified", referral.note].filter(Boolean).join(" · ");
      return `<div class="directory-row"><span class="company-avatar">${escapeHtml(initials(referral.name))}</span><div class="directory-copy"><strong>${escapeHtml(referral.name)}</strong><span>${escapeHtml(details)}</span></div>${contactLink}<button class="danger-action" data-delete="referral" data-id="${escapeHtml(referral.id)}" aria-label="Remove ${escapeHtml(referral.name)}">×</button></div>`;
    }).join("")}</div>`;
  }

  function renderPending() {
    const container = document.getElementById("all-pending");
    document.getElementById("pending-list-count").textContent = state.pending.length;
    if (!state.pending.length) {
      container.innerHTML = emptyState("Nothing waiting in the wings", "Add a company you’re planning to apply to.");
      return;
    }
    container.innerHTML = `<div class="directory-list">${[...state.pending].sort((a, b) => String(a.date || "9999").localeCompare(String(b.date || "9999"))).map((entry) => `<div class="directory-row"><span class="company-avatar">${escapeHtml(initials(entry.company))}</span><div class="directory-copy"><strong>${escapeHtml(entry.company)}</strong><span>${escapeHtml(entry.role || "Application planned")}${entry.date ? ` · Target ${formatDate(entry.date)}` : ""}</span></div><button class="row-action" data-promote="${escapeHtml(entry.id)}">Mark applied</button><button class="danger-action" data-delete="pending" data-id="${escapeHtml(entry.id)}" aria-label="Remove ${escapeHtml(entry.company)}">×</button></div>`).join("")}</div>`;
  }

  function render() {
    renderOverview();
    renderApplications();
    renderCompanies();
    renderReferrals();
    renderPending();
  }

  function showToast(message) {
    const toast = document.getElementById("toast");
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 2800);
  }

  function setStatus(applicationId, status) {
    const application = state.applications.find((entry) => entry.id === applicationId);
    if (!application || !statuses.includes(status)) return;
    application.status = status;
    application.updatedAt = new Date().toISOString();
    saveState();
    render();
    showToast(`${application.company}: ${status}`);
  }

  function addApplication(values) {
    const company = clean(values.company);
    if (!company) return;
    const status = statuses.includes(values.status) ? values.status : "Applied";
    state.applications.push({
      id: id(), company, role: clean(values.role), status,
      date: clean(values.date) || new Date().toISOString().slice(0, 10),
      referral: clean(values.referral), notes: clean(values.notes), createdAt: new Date().toISOString()
    });
    ensureCompany(company);
    if (values.referral) addReferral(values.referral, company, "");
    saveState();
    render();
  }

  function showView(name) {
    document.querySelectorAll(".view").forEach((view) => view.classList.toggle("active", view.id === `view-${name}`));
    document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === name));
    const titles = { overview: "Overview", applications: "Applications", companies: "Companies", referrals: "Referrals", pending: "To apply" };
    document.getElementById("current-page").textContent = titles[name] || "Overview";
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openDialog(id) {
    const dialog = document.getElementById(id);
    if (dialog && typeof dialog.showModal === "function") dialog.showModal();
  }

  function closeDialog(button) {
    const dialog = button.closest("dialog");
    if (dialog) dialog.close();
  }

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = "";
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      if (character === '"' && quoted && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = !quoted;
      } else if (character === "," && !quoted) {
        row.push(field.trim());
        field = "";
      } else if ((character === "\n" || character === "\r") && !quoted) {
        if (character === "\r" && text[index + 1] === "\n") index += 1;
        row.push(field.trim());
        if (row.some(Boolean)) rows.push(row);
        row = [];
        field = "";
      } else {
        field += character;
      }
    }
    row.push(field.trim());
    if (row.some(Boolean)) rows.push(row);
    return rows;
  }

  function normalizeHeader(header) {
    return String(header || "").toLocaleLowerCase().replace(/[^a-z0-9]/g, "");
  }

  function findColumn(headers, candidates) {
    const normalized = headers.map(normalizeHeader);
    return normalized.findIndex((header) => candidates.some((candidate) => header === candidate || header.includes(candidate)));
  }

  function normalizeStatus(value) {
    const status = clean(value).toLocaleLowerCase();
    if (!status) return "Applied";
    if (status.includes("reject") || status.includes("declin")) return "Rejected";
    if (status.includes("process") || status.includes("interview") || status.includes("screen") || status.includes("assessment")) return "Process started";
    if (status.includes("offer")) return "Offer";
    if (status.includes("appl") || status.includes("sent") || status.includes("submitted")) return "Applied";
    return "Applied";
  }

  function normalizeDate(value) {
    const text = clean(value);
    if (!text) return "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) return "";
    return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
  }

  function importCsv(text) {
    const rows = parseCsv(text);
    if (rows.length < 2) throw new Error("The CSV is empty or has no application rows.");
    const headers = rows[0];
    let companyColumn = findColumn(headers, ["company", "employer", "organization", "organisation"]);
    if (companyColumn < 0) companyColumn = 0;
    const roleColumn = findColumn(headers, ["role", "position", "jobtitle", "title"]);
    const statusColumn = findColumn(headers, ["status", "stage", "result", "outcome"]);
    const dateColumn = findColumn(headers, ["dateapplied", "applieddate", "date", "submitted"]);
    const referralColumn = findColumn(headers, ["referral", "referredby", "contact"]);
    const notesColumn = findColumn(headers, ["notes", "comments", "details"]);
    let imported = 0;
    rows.slice(1).forEach((row) => {
      const company = clean(row[companyColumn]);
      if (!company) return;
      const parsedDate = dateColumn >= 0 ? normalizeDate(row[dateColumn]) : "";
      const referral = referralColumn >= 0 ? clean(row[referralColumn]) : "";
      state.applications.push({
        id: id(), company,
        role: roleColumn >= 0 ? clean(row[roleColumn]) : "",
        status: statusColumn >= 0 ? normalizeStatus(row[statusColumn]) : "Applied",
        date: parsedDate,
        referral, notes: notesColumn >= 0 ? clean(row[notesColumn]) : "",
        createdAt: new Date().toISOString()
      });
      ensureCompany(company);
      if (referral) addReferral(referral, company, "");
      imported += 1;
    });
    if (!imported) throw new Error("No rows with a company name were found. Check the first column or your CSV headers.");
    return imported;
  }

  document.getElementById("today-label").textContent = new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

  document.addEventListener("click", (event) => {
    const target = event.target.closest("button, [data-open-dialog], label.import-button");
    if (!target) return;
    if (target.dataset.view) showView(target.dataset.view);
    if (target.dataset.navigate) showView(target.dataset.navigate);
    if (target.dataset.openDialog) openDialog(target.dataset.openDialog);
    if (target.hasAttribute("data-close-dialog")) closeDialog(target);
    if (target.dataset.setStatus) setStatus(target.dataset.setStatus, target.dataset.status);
    if (target.dataset.addCounter) {
      const counter = target.dataset.addCounter;
      if (!Object.hasOwn(state.manualCounts, counter)) return;
      state.manualCounts[counter] += 1;
      saveState();
      render();
      const labels = { applied: "Total applied", rejected: "Rejected", process: "Process started" };
      showToast(`${labels[counter]} increased`);
    }
    if (target.dataset.promote) {
      const pending = state.pending.find((entry) => entry.id === target.dataset.promote);
      if (!pending) return;
      state.pending = state.pending.filter((entry) => entry.id !== pending.id);
      state.applications.push({
        id: id(), company: pending.company, role: pending.role, status: "Applied",
        date: new Date().toISOString().slice(0, 10), referral: "", notes: "", createdAt: new Date().toISOString()
      });
      ensureCompany(pending.company);
      saveState();
      render();
      showToast(`${pending.company} marked as applied`);
    }
    if (target.dataset.delete) {
      const collection = target.dataset.delete === "company" ? "companies" : target.dataset.delete === "referral" ? "referrals" : "pending";
      state[collection] = state[collection].filter((entry) => entry.id !== target.dataset.id);
      saveState();
      render();
      showToast("Removed from your list");
    }
  });

  document.addEventListener("change", (event) => {
    if (!(event.target instanceof HTMLInputElement)) return;
    const input = event.target.closest("input[data-company-field]");
    if (!input) return;
    const company = state.companies.find((entry) => entry.id === input.dataset.companyId);
    const field = input.dataset.companyField;
    if (!company || !editableCompanyFields.has(field)) return;

    const value = clean(input.value);
    if (field === "name") {
      if (!value) {
        showToast("Company name cannot be empty");
        render();
        return;
      }
      if (state.companies.some((entry) => entry.id !== company.id && normalizedCompany(entry.name) === normalizedCompany(value))) {
        showToast("That company is already on your list");
        render();
        return;
      }
      const previousName = company.name;
      company.name = value;
      [...state.applications, ...state.referrals, ...state.pending].forEach((entry) => {
        if (normalizedCompany(entry.company) === normalizedCompany(previousName)) entry.company = value;
      });
    } else {
      company[field] = value;
    }
    saveState();
    render();
  });

  document.getElementById("application-form").addEventListener("submit", (event) => {
    event.preventDefault();
    addApplication(Object.fromEntries(new FormData(event.currentTarget).entries()));
    event.currentTarget.reset();
    event.currentTarget.querySelector('[name="date"]').value = new Date().toISOString().slice(0, 10);
    document.getElementById("application-dialog").close();
    showToast("Application saved");
  });

  document.getElementById("company-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    const company = clean(values.company);
    if (state.companies.some((entry) => normalizedCompany(entry.name) === normalizedCompany(company))) {
      showToast("That company is already on your list");
      return;
    }
    ensureCompany(company, values.website);
    saveState();
    render();
    event.currentTarget.reset();
    document.getElementById("company-dialog").close();
    showToast("Company added");
  });

  document.getElementById("referral-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    const before = state.referrals.length;
    addReferral(values.name, values.company, values.contact);
    if (before === state.referrals.length) {
      showToast("That referral is already on your list");
      return;
    }
    saveState();
    render();
    event.currentTarget.reset();
    document.getElementById("referral-dialog").close();
    showToast("Referral added");
  });

  document.getElementById("pending-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    const company = clean(values.company);
    if (state.pending.some((entry) => normalizedCompany(entry.company) === normalizedCompany(company))) {
      showToast("That company is already on your apply list");
      return;
    }
    state.pending.push({ id: id(), company, role: clean(values.role), date: clean(values.date), createdAt: new Date().toISOString() });
    ensureCompany(company);
    saveState();
    render();
    event.currentTarget.reset();
    document.getElementById("pending-dialog").close();
    showToast("Added to your apply list");
  });

  document.getElementById("application-search").addEventListener("input", renderApplications);

  document.getElementById("sheet-import").addEventListener("change", async (event) => {
    const input = event.currentTarget;
    const file = input.files[0];
    if (!file) return;
    try {
      let imported;
      if (file.name.toLocaleLowerCase().endsWith(".xlsx")) {
        const formData = new FormData();
        formData.append("file", file);
        const response = await fetch("/api/import-xlsx", { method: "POST", body: formData });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not import this Excel file.");
        state.baseline = result.baseline;
        mergeImportedRows(state.companies, result.companies, "name");
        mergeImportedRows(state.referrals, result.referrals, "name", true);
        mergeImportedRows(state.pending, result.pending, "company");
        imported = result.imported;
      } else {
        imported = importCsv(await file.text());
      }
      saveState();
      render();
      showToast(`Imported ${imported} spreadsheet entr${imported === 1 ? "y" : "ies"}`);
    } catch (error) {
      console.error("Could not import spreadsheet file.", error);
      showToast(error instanceof Error ? error.message : "Could not import this CSV.");
    } finally {
      input.value = "";
    }
  });

  document.getElementById("application-form").querySelector('[name="date"]').value = new Date().toISOString().slice(0, 10);
  initialize();
}());
