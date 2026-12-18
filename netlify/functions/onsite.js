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

    // Mode A: Fetch Onsite cases for a specific engineer ID (e.g. P19-023)
    if (engineerId) {
      if (!/^[A-Z0-9_-]{3,20}$/.test(engineerId)) {
        return jsonResponse(400, {
          error: "INVALID_ENGINEER",
          message: "รูปแบบรหัสช่างไม่ถูกต้อง (ตัวอย่าง: P19-023)"
        });
      }

      const targetDate = requestedDate || getTodayBangkok();
      let source = "search-onsite";

      // Primary: POST /api/it/task/search-onsite { date, engineer }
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
        const rows = extractRows(searchRes.data);
        for (const row of rows) {
          pushItem(row, targetDate);
        }
      }

      // Fallback: GET /api/view-assigned/{date}/all -> filter by emp_id
      if (!cases.length) {
        source = "view-assigned";
        const vaRes = await fetchJson(
          `https://api.aittservice.com/api/view-assigned/${encodeURIComponent(targetDate)}/all`,
          authHeader
        );
        if (vaRes.error === "TOKEN_EXPIRED") {
          return jsonResponse(401, {
            error: "TOKEN_EXPIRED",
            message: "AITT_TOKEN หมดอายุ กรุณาอัปเดตค่า AITT_TOKEN ในหลังบ้าน Netlify"
          });
        }
        if (!vaRes.error && vaRes.data && Array.isArray(vaRes.data.data)) {
          for (const eng of vaRes.data.data) {
            const empId = String((eng && eng.emp_id) || "").trim().toUpperCase();
            if (empId === engineerId && Array.isArray(eng.cases)) {
              for (const c of eng.cases) {
                pushItem(c, targetDate);
              }
            }
          }
        }
      }

      return jsonResponse(200, {
        status: `engineer:${engineerId}`,
        engineer: engineerId,
        date: targetDate,
        source,
        total: cases.length,
        cases
      });
    }

    // Mode B: Default — fetch Onsite cases of the AITT_TOKEN owner
    const schedRes = await fetchJson(
      "https://api.aittservice.com/api/engineer/check-scheduled",
      authHeader
    );

    if (schedRes.error === "TOKEN_EXPIRED") {
      return jsonResponse(401, {
        error: "TOKEN_EXPIRED",
        message: "AITT_TOKEN หมดอายุ กรุณาอัปเดตค่า AITT_TOKEN ในหลังบ้าน Netlify"
      });
    }
    if (schedRes.error) {
      return jsonResponse(schedRes.status || 502, {
        error: "UPSTREAM_ERROR",
        message: `ตรวจสอบสถานะ Onsite ไม่สำเร็จ (HTTP ${schedRes.status})`
      });
    }

    const sched = schedRes.data || {};
    const status = String(sched.status || "");
    const detailDates = Array.isArray(sched.detail) ? sched.detail : [];

    const targetDates = [];
    if (requestedDate) {
      targetDates.push(requestedDate);
    } else if (detailDates.length > 0) {
      for (const d of detailDates) {
        if (d && d.onsite_at && !targetDates.includes(String(d.onsite_at))) {
          targetDates.push(String(d.onsite_at));
        }
      }
    }

    if (targetDates.length > 0) {
      for (const dt of targetDates) {
        const listRes = await fetchJson(
          `https://api.aittservice.com/api/engineer/view-assigned/${encodeURIComponent(dt)}`,
          authHeader
        );
        if (listRes.error === "TOKEN_EXPIRED") {
          return jsonResponse(401, {
            error: "TOKEN_EXPIRED",
            message: "AITT_TOKEN หมดอายุ กรุณาอัปเดตค่า AITT_TOKEN ในหลังบ้าน Netlify"
          });
        }
        if (listRes.error) {
          return jsonResponse(listRes.status || 502, {
            error: "UPSTREAM_ERROR",
            message: `ดึงรายการใบงาน Onsite (${dt}) ไม่สำเร็จ (HTTP ${listRes.status})`
          });
        }
        for (const row of extractRows(listRes.data)) {
          pushItem(row, dt);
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
      if (!listRes.error) {
        for (const row of extractRows(listRes.data)) {
          pushItem(row, todayBkk);
        }
      }
    }

    return jsonResponse(200, {
      status,
      dates: detailDates,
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
