function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    },
    body: JSON.stringify(body)
  };
}

function getTodayBangkok() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year").value;
  const m = parts.find((p) => p.type === "month").value;
  const d = parts.find((p) => p.type === "day").value;
  return `${y}-${m}-${d}`;
}

async function fetchJson(url, authHeader, options = {}) {
  const method = options.method || "GET";
  const headers = {
    "Accept": "application/json",
    "Authorization": authHeader
  };
  const fetchOpts = { method, headers };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    fetchOpts.body = JSON.stringify(options.body);
  }
  const resp = await fetch(url, fetchOpts);
  if (resp.status === 401 || resp.status === 403) {
    return { error: "TOKEN_EXPIRED", status: 401 };
  }
  if (!resp.ok) {
    return { error: "UPSTREAM_ERROR", status: resp.status };
  }
  const data = await resp.json().catch(() => null);
  return { data };
}

function normalizeCaseItem(item, onsiteAt) {
  if (!item || typeof item !== "object") return null;
  const maincaseId = item.maincase_id != null ? String(item.maincase_id).trim() : "";
  const caseId = item.case_id != null ? String(item.case_id).trim() : "";
  const hpCaseId = item.hp_case_id != null ? String(item.hp_case_id).trim() : "";
  const id = maincaseId || caseId || hpCaseId;
  if (!id || !/^[A-Za-z]{0,4}\d{5,12}$/.test(id)) return null;

  return {
    id,
    maincase_id: maincaseId || id,
    case_id: caseId || hpCaseId || "",
    subcase_id: item.subcase_id != null ? String(item.subcase_id).trim() : "",
    project_name: item.project_name || item.project_code || "",
    site_name: item.site_name || "",
    customer_name: item.customer_name || "",
    status: item.status || item.subcase_status || "",
    onsite_at: onsiteAt || item.onsite_at || ""
  };
}

function extractRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.data)) return payload.data;
  if (payload && Array.isArray(payload.cases)) return payload.cases;
  return [];
}

function extractEmpIdFromAccount(accountPayload) {
  if (!accountPayload || typeof accountPayload !== "object") return "";
  const direct = accountPayload.emp_id || accountPayload.emp_code || accountPayload.engineer_id;
  if (direct) return String(direct).trim().toUpperCase();
  if (accountPayload.data && typeof accountPayload.data === "object") {
    const nested = accountPayload.data.emp_id || accountPayload.data.emp_code || accountPayload.data.engineer_id;
    if (nested) return String(nested).trim().toUpperCase();
  }
  return "";
}

exports.handler = async (event) => {
  if (event.httpMethod !== "GET") {
    return jsonResponse(405, { error: "METHOD_NOT_ALLOWED", message: "รองรับเฉพาะ GET" });
  }

  const rawToken = (process.env.AITT_TOKEN || "").trim();
  if (!rawToken) {
    return jsonResponse(500, {
      error: "MISSING_ENV",
      message: "ยังไม่ได้ตั้งค่า AITT_TOKEN ใน Environment Variables ของ Netlify"
    });
  }

  const qs = event.queryStringParameters || {};
  const authHeader = /^Bearer\s+/i.test(rawToken) ? rawToken : `Bearer ${rawToken}`;
  const requestedDate = String(qs.date || "").trim();
  const engineerId = String(qs.engineer || "").trim().toUpperCase();

  try {
    const seenIds = new Set();
    const cases = [];

    const pushItem = (rawItem, onsiteAt) => {
      const norm = normalizeCaseItem(rawItem, onsiteAt);
      if (!norm) return;
      if (seenIds.has(norm.id)) return;
      seenIds.add(norm.id);
      cases.push(norm);
    };

    const fetchOwnOnsite = async (specificDate) => {
      if (specificDate) {
        const listRes = await fetchJson(
          `https://api.aittservice.com/api/engineer/view-assigned/${encodeURIComponent(specificDate)}`,
          authHeader
        );
        if (listRes.error === "TOKEN_EXPIRED") return { error: "TOKEN_EXPIRED" };
        if (!listRes.error) {
          for (const row of extractRows(listRes.data)) {
            pushItem(row, specificDate);
          }
        }
        return { ok: true, status: "Onsite", dates: [{ onsite_at: specificDate }] };
      }

      const schedRes = await fetchJson(
        "https://api.aittservice.com/api/engineer/check-scheduled",
        authHeader
      );
      if (schedRes.error === "TOKEN_EXPIRED") return { error: "TOKEN_EXPIRED" };
      if (schedRes.error) {
        return { error: "UPSTREAM_ERROR", status: schedRes.status };
      }

      const sched = schedRes.data || {};
      const status = String(sched.status || "");
      const detailDates = Array.isArray(sched.detail) ? sched.detail : [];

      const targetDates = [];
      for (const d of detailDates) {
        if (d && d.onsite_at && !targetDates.includes(String(d.onsite_at))) {
          targetDates.push(String(d.onsite_at));
        }
      }

      if (targetDates.length > 0) {
        for (const dt of targetDates) {
          const listRes = await fetchJson(
            `https://api.aittservice.com/api/engineer/view-assigned/${encodeURIComponent(dt)}`,
            authHeader
          );
          if (listRes.error === "TOKEN_EXPIRED") return { error: "TOKEN_EXPIRED" };
          if (!listRes.error) {
            for (const row of extractRows(listRes.data)) {
              pushItem(row, dt);
            }
          }
        }
      } else if (Array.isArray(sched.data) && sched.data.length > 0) {
        for (const row of sched.data) {
          pushItem(row, row && row.onsite_at ? String(row.onsite_at) : getTodayBangkok());
        }
      } else {
        const todayBkk = getTodayBangkok();
        const listRes = await fetchJson(
          `https://api.aittservice.com/api/engineer/view-assigned/${encodeURIComponent(todayBkk)}`,
          authHeader
        );
        if (listRes.error === "TOKEN_EXPIRED") return { error: "TOKEN_EXPIRED" };
        if (!listRes.error) {
          for (const row of extractRows(listRes.data)) {
            pushItem(row, todayBkk);
          }
        }
      }

      return { ok: true, status, dates: detailDates };
    };

    // Mode A: Fetch Onsite cases for a specific engineer ID (e.g. P19-023)
    if (engineerId) {
      if (!/^[A-Z0-9_-]{3,20}$/.test(engineerId)) {
        return jsonResponse(400, {
          error: "INVALID_ENGINEER",
          message: "รูปแบบรหัสช่างไม่ถูกต้อง (ตัวอย่าง: P19-023)"
        });
      }

      const targetDate = requestedDate || getTodayBangkok();
      let source = "";

      // Step 1: If engineerId matches the AITT_TOKEN owner, use the direct /api/engineer/view-assigned endpoint
      const acctRes = await fetchJson(
        "https://api.aittservice.com/api/account-detail",
        authHeader
      );
      if (acctRes.error === "TOKEN_EXPIRED") {
        return jsonResponse(401, {
          error: "TOKEN_EXPIRED",
          message: "AITT_TOKEN หมดอายุ กรุณาอัปเดตค่า AITT_TOKEN ในหลังบ้าน Netlify"
        });
      }

      const ownerEmpId = !acctRes.error ? extractEmpIdFromAccount(acctRes.data) : "";
      if (ownerEmpId && ownerEmpId === engineerId) {
        const ownRes = await fetchOwnOnsite(requestedDate || targetDate);
        if (ownRes.error === "TOKEN_EXPIRED") {
          return jsonResponse(401, {
            error: "TOKEN_EXPIRED",
            message: "AITT_TOKEN หมดอายุ กรุณาอัปเดตค่า AITT_TOKEN ในหลังบ้าน Netlify"
          });
        }
        if (cases.length > 0) {
          source = "engineer-view-assigned";
        }
      }

      // Step 2: Query active zones via /api/get-zone/{date} and fetch /api/view-assigned/{date}/{branch_id}
      if (!cases.length) {
        const zoneRes = await fetchJson(
          `https://api.aittservice.com/api/get-zone/${encodeURIComponent(targetDate)}`,
          authHeader
        );
        if (zoneRes.error === "TOKEN_EXPIRED") {
          return jsonResponse(401, {
            error: "TOKEN_EXPIRED",
            message: "AITT_TOKEN หมดอายุ กรุณาอัปเดตค่า AITT_TOKEN ในหลังบ้าน Netlify"
          });
        }

        const rawZones =
          zoneRes && !zoneRes.error && zoneRes.data
            ? (Array.isArray(zoneRes.data.zone)
                ? zoneRes.data.zone
                : Array.isArray(zoneRes.data)
                  ? zoneRes.data
                  : [])
            : [];

        const branchIds = [];
        for (const z of rawZones) {
          const bid = z && z.branch_id != null ? String(z.branch_id).trim() : "";
          if (bid && !branchIds.includes(bid)) branchIds.push(bid);
        }

        if (branchIds.length > 0) {
          const zoneResults = await Promise.all(
            branchIds.slice(0, 30).map((bid) =>
              fetchJson(
                `https://api.aittservice.com/api/view-assigned/${encodeURIComponent(targetDate)}/${encodeURIComponent(bid)}`,
                authHeader
              )
            )
          );

          for (const vaRes of zoneResults) {
            if (!vaRes || vaRes.error || !vaRes.data) continue;
            const engList = Array.isArray(vaRes.data.data)
              ? vaRes.data.data
              : Array.isArray(vaRes.data)
                ? vaRes.data
                : [];
            for (const eng of engList) {
              const empId = String((eng && (eng.emp_id || eng.emp_code)) || "").trim().toUpperCase();
              if (empId === engineerId && Array.isArray(eng.cases)) {
                for (const c of eng.cases) {
                  pushItem(c, targetDate);
                }
              }
            }
          }

          if (cases.length > 0) {
            source = "view-assigned-by-zone";
          }
        }
      }

      // Step 3: Fallback to POST /api/it/task/search-onsite (historical/GPS-logged records)
      if (!cases.length) {
        const searchRes = await fetchJson(
          "https://api.aittservice.com/api/it/task/search-onsite",
          authHeader,
          {
            method: "POST",
            body: { date: targetDate, engineer: engineerId }
          }
        );
        if (searchRes.error === "TOKEN_EXPIRED") {
          return jsonResponse(401, {
            error: "TOKEN_EXPIRED",
            message: "AITT_TOKEN หมดอายุ กรุณาอัปเดตค่า AITT_TOKEN ในหลังบ้าน Netlify"
          });
        }
        if (!searchRes.error && searchRes.data) {
          for (const row of extractRows(searchRes.data)) {
            pushItem(row, targetDate);
          }
          if (cases.length > 0) {
            source = "search-onsite";
          }
        }
      }

      return jsonResponse(200, {
        status: `engineer:${engineerId}`,
        engineer: engineerId,
        date: targetDate,
        source: source || "none",
        total: cases.length,
        cases
      });
    }

    // Mode B: Default — fetch Onsite cases of the AITT_TOKEN owner
    const ownRes = await fetchOwnOnsite(requestedDate);
    if (ownRes.error === "TOKEN_EXPIRED") {
      return jsonResponse(401, {
        error: "TOKEN_EXPIRED",
        message: "AITT_TOKEN หมดอายุ กรุณาอัปเดตค่า AITT_TOKEN ในหลังบ้าน Netlify"
      });
    }
    if (ownRes.error) {
      return jsonResponse(ownRes.status || 502, {
        error: "UPSTREAM_ERROR",
        message: `ตรวจสอบสถานะ Onsite ไม่สำเร็จ (HTTP ${ownRes.status})`
      });
    }

    return jsonResponse(200, {
      status: ownRes.status,
      dates: ownRes.dates,
      total: cases.length,
      cases
    });
  } catch (err) {
    return jsonResponse(502, {
      error: "FETCH_FAILED",
      message: `เชื่อมต่อระบบ AITT ไม่สำเร็จ: ${err.message}`
    });
  }
};
