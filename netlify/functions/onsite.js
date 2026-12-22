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
  if (resp.status === 401) {
    return { error: "TOKEN_EXPIRED", status: 401 };
  }
  if (resp.status === 403) {
    return { error: "FORBIDDEN", status: 403 };
  }
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    return { error: "UPSTREAM_ERROR", status: resp.status, detail: detail.slice(0, 200) };
  }
  const data = await resp.json().catch(() => null);
  return { status: resp.status, data };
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
  if (!payload || typeof payload !== "object") return [];
  const candidates = [
    payload.data,
    payload.cases,
    payload.result,
    payload.results,
    payload.items,
    payload.rows,
    payload.list,
    payload.tasks
  ];
  for (const c of candidates) {
    if (Array.isArray(c)) return c;
  }
  if (payload.data && typeof payload.data === "object") {
    if (Array.isArray(payload.data.data)) return payload.data.data;
    if (Array.isArray(payload.data.cases)) return payload.data.cases;
    if (Array.isArray(payload.data.items)) return payload.data.items;
  }
  return [];
}

function extractZones(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  const candidates = [
    payload.zone,
    payload.zones,
    payload.branches,
    payload.data,
    payload.data && payload.data.zone,
    payload.data && payload.data.zones,
    payload.data && payload.data.branches
  ];
  for (const c of candidates) {
    if (Array.isArray(c)) return c;
  }
  return [];
}

function extractBranchId(z) {
  if (z == null) return "";
  if (typeof z === "string" || typeof z === "number") return String(z).trim();
  const val = z.branch_id ?? z.zone_id ?? z.id ?? z.branchId ?? z.zoneId ?? z.code;
  return val != null ? String(val).trim() : "";
}

function extractEmpId(obj) {
  if (!obj || typeof obj !== "object") return "";
  const direct =
    obj.emp_id ||
    obj.emp_code ||
    obj.engineer_id ||
    obj.employee_id ||
    obj.eng_id ||
    obj.code;
  if (direct) return String(direct).trim().toUpperCase();
  if (obj.data && typeof obj.data === "object") {
    const nested =
      obj.data.emp_id ||
      obj.data.emp_code ||
      obj.data.engineer_id ||
      obj.data.employee_id;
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
  const isDebug = qs.debug === "1" || qs.debug === "true";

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

    // Mode A: Fetch Onsite cases for a specific engineer ID
    if (engineerId) {
      if (!/^[A-Z0-9_-]{3,20}$/.test(engineerId)) {
        return jsonResponse(400, {
          error: "INVALID_ENGINEER",
          message: "รูปแบบรหัสช่างไม่ถูกต้อง (ตัวอย่าง: P19-023)"
        });
      }

      const targetDate = requestedDate || getTodayBangkok();
      let source = "";
      const debugInfo = {};

      // Step 1: Direct endpoint if engineerId matches AITT_TOKEN owner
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

      const ownerEmpId = !acctRes.error ? extractEmpId(acctRes.data) : "";
      debugInfo.ownerEmpId = ownerEmpId;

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

      // Step 2: Query active zones and /api/view-assigned/{date}/{branch_id}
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

        const rawZones = !zoneRes.error ? extractZones(zoneRes.data) : [];
        const branchIds = [];
        for (const z of rawZones) {
          const bid = extractBranchId(z);
          if (bid && !branchIds.includes(bid)) branchIds.push(bid);
        }

        debugInfo.zone = {
          status: zoneRes.status || null,
          error: zoneRes.error || null,
          keys: zoneRes.data && typeof zoneRes.data === "object" ? Object.keys(zoneRes.data) : null,
          count: rawZones.length,
          branchIds: branchIds.slice(0, 15),
          sample: rawZones[0] || null
        };

        if (branchIds.length > 0) {
          const zoneResults = await Promise.all(
            branchIds.slice(0, 100).map((bid) =>
              fetchJson(
                `https://api.aittservice.com/api/view-assigned/${encodeURIComponent(targetDate)}/${encodeURIComponent(bid)}`,
                authHeader
              )
            )
          );

          let okCount = 0;
          let sampleStatus = null;
          let sampleKeys = null;
          let sampleRowKeys = null;
          const foundEmpIds = new Set();

          for (const vaRes of zoneResults) {
            if (!vaRes) continue;
            if (sampleStatus == null) sampleStatus = vaRes.status || vaRes.error || null;
            if (vaRes.error || !vaRes.data) continue;
            okCount++;

            if (!sampleKeys && typeof vaRes.data === "object") {
              sampleKeys = Array.isArray(vaRes.data) ? ["Array"] : Object.keys(vaRes.data);
            }

            const engList = extractRows(vaRes.data);
            for (const eng of engList) {
              if (!sampleRowKeys && eng && typeof eng === "object") {
                sampleRowKeys = Object.keys(eng);
              }
              const empId = extractEmpId(eng);
              if (empId) foundEmpIds.add(empId);

              if (empId === engineerId) {
                const nestedCases = Array.isArray(eng.cases)
                  ? eng.cases
                  : Array.isArray(eng.tasks)
                    ? eng.tasks
                    : Array.isArray(eng.data)
                      ? eng.data
                      : null;

                if (nestedCases) {
                  for (const c of nestedCases) pushItem(c, targetDate);
                } else {
                  pushItem(eng, targetDate);
                }
              }
            }
          }

          debugInfo.viewAssigned = {
            queried: branchIds.length,
            okCount,
            sampleStatus,
            sampleKeys,
            sampleRowKeys,
            foundEmpIds: Array.from(foundEmpIds).slice(0, 20)
          };

          if (cases.length > 0) {
            source = "view-assigned-by-zone";
          }
        }
      }

      // Step 3: Fallback to POST /api/it/task/search-onsite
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

        debugInfo.searchOnsite = {
          status: searchRes.status || null,
          error: searchRes.error || null,
          keys: searchRes.data && typeof searchRes.data === "object"
            ? (Array.isArray(searchRes.data) ? ["Array"] : Object.keys(searchRes.data))
            : null,
          detail: searchRes.detail || null
        };

        if (!searchRes.error && searchRes.data) {
          for (const row of extractRows(searchRes.data)) {
            pushItem(row, targetDate);
          }
          if (cases.length > 0) {
            source = "search-onsite";
          }
        }
      }

      const payload = {
        status: `engineer:${engineerId}`,
        engineer: engineerId,
        date: targetDate,
        source: source || "none",
        total: cases.length,
        cases
      };
      if (isDebug) payload.debug = debugInfo;

      return jsonResponse(200, payload);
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
