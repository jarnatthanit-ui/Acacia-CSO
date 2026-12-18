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

async function searchMainCaseId(searchText, authHeader) {
  const resp = await fetch("https://api.aittservice.com/api/search-case", {
    method: "POST",
    headers: {
      "Accept": "application/json",
      "Content-Type": "application/json",
      "Authorization": authHeader
    },
    body: JSON.stringify({ searchtext: String(searchText) })
  });

  if (resp.status === 401 || resp.status === 403) {
    return { error: "TOKEN_EXPIRED", status: 401 };
  }
  if (!resp.ok) {
    return { error: "UPSTREAM_ERROR", status: resp.status };
  }

  const payload = await resp.json();
  const list = Array.isArray(payload && payload.data) ? payload.data : [];
  if (!list.length) {
    return { error: "NOT_FOUND", status: 404 };
  }

  const targetUpper = String(searchText).trim().toUpperCase();
  const exact = list.find((item) => {
    const cands = [item.case_id, item.maincase_id, item.hp_case_id, item.case_refer];
    return cands.some((v) => String(v || "").trim().toUpperCase() === targetUpper);
  });
  const picked = exact || list[0];
  if (!picked || !picked.maincase_id) {
    return { error: "NOT_FOUND", status: 404 };
  }

  return { maincaseId: String(picked.maincase_id).trim() };
}

async function fetchCaseDetail(maincaseId, authHeader) {
  const resp = await fetch(
    `https://api.aittservice.com/api/casedetail/${encodeURIComponent(maincaseId)}`,
    {
      method: "GET",
      headers: {
        "Accept": "application/json",
        "Authorization": authHeader
      }
    }
  );

  if (resp.status === 401 || resp.status === 403) {
    return { error: "TOKEN_EXPIRED", status: 401 };
  }
  if (!resp.ok) {
    return { error: "UPSTREAM_ERROR", status: resp.status };
  }

  const data = await resp.json();
  if (!data || (!data.maincase_id && !data.case_id && !data.nonhp_log)) {
    return { error: "NOT_FOUND", status: 404 };
  }

  return { data };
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

  let inputId = (event.queryStringParameters && event.queryStringParameters.id) || "";
  if (!inputId && event.path) {
    const m = event.path.match(/([A-Za-z]{0,4}\d{5,12})$/);
    if (m) inputId = m[1];
  }
  inputId = String(inputId).trim().toUpperCase();

  if (!/^[A-Z]{0,4}\d{5,12}$/.test(inputId)) {
    return jsonResponse(400, {
      error: "INVALID_ID",
      message: "เลขเคสไม่ถูกต้อง (ตัวอย่าง: 1479305, 2612180099 หรือ N6910022911)"
    });
  }

  const authHeader = /^Bearer\s+/i.test(rawToken) ? rawToken : `Bearer ${rawToken}`;
  const hasLetterPrefix = /^[A-Z]/.test(inputId);

  try {
    let targetMainCaseId = inputId;

    // Alphanumeric Case ID (e.g. N6910022911) or 9-12 digit Case ID (e.g. 2612180099): search via /api/search-case first
    if (hasLetterPrefix || inputId.length >= 9) {
      const found = await searchMainCaseId(inputId, authHeader);
      if (found.error === "TOKEN_EXPIRED") {
        return jsonResponse(401, {
          error: "TOKEN_EXPIRED",
          message: "AITT_TOKEN หมดอายุ กรุณาอัปเดตค่า AITT_TOKEN ในหลังบ้าน Netlify"
        });
      }
      if (found.error === "NOT_FOUND") {
        return jsonResponse(404, {
          error: "NOT_FOUND",
          message: `ไม่พบเคสไอดี ${inputId} ในระบบ AITT`
        });
      }
      if (found.error) {
        return jsonResponse(found.status || 502, {
          error: "UPSTREAM_ERROR",
          message: `ค้นหาเคสไม่สำเร็จ (HTTP ${found.status})`
        });
      }
      targetMainCaseId = found.maincaseId;
    }

    let detail = await fetchCaseDetail(targetMainCaseId, authHeader);

    // Fallback: if short numeric ID wasn't found directly as maincase_id, try /api/search-case
    if (detail.error === "NOT_FOUND" && !hasLetterPrefix && inputId.length < 9) {
      const found = await searchMainCaseId(inputId, authHeader);
      if (found.maincaseId && found.maincaseId !== targetMainCaseId) {
        detail = await fetchCaseDetail(found.maincaseId, authHeader);
      }
    }

    if (detail.error === "TOKEN_EXPIRED") {
      return jsonResponse(401, {
        error: "TOKEN_EXPIRED",
        message: "AITT_TOKEN หมดอายุ กรุณาอัปเดตค่า AITT_TOKEN ในหลังบ้าน Netlify"
      });
    }
    if (detail.error === "NOT_FOUND") {
      return jsonResponse(404, {
        error: "NOT_FOUND",
        message: `ไม่พบข้อมูลเคส ${inputId}`
      });
    }
    if (detail.error) {
      return jsonResponse(detail.status || 502, {
        error: "UPSTREAM_ERROR",
        message: `ระบบ AITT ตอบกลับ HTTP ${detail.status}`
      });
    }

    return jsonResponse(200, detail.data);
  } catch (err) {
    return jsonResponse(502, {
      error: "FETCH_FAILED",
      message: `เชื่อมต่อระบบ AITT ไม่สำเร็จ: ${err.message}`
    });
  }
};