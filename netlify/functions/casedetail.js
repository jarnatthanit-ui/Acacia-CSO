const crypto = require("crypto");

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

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

exports.handler = async (event) => {
  if (event.httpMethod !== "GET") {
    return jsonResponse(405, { error: "METHOD_NOT_ALLOWED", message: "รองรับเฉพาะ GET" });
  }

  const appPin = (process.env.APP_PIN || "").trim();
  const rawToken = (process.env.AITT_TOKEN || "").trim();

  if (!appPin) {
    return jsonResponse(500, {
      error: "MISSING_ENV",
      message: "ยังไม่ได้ตั้งค่า APP_PIN ใน Environment Variables ของ Netlify"
    });
  }
  if (!rawToken) {
    return jsonResponse(500, {
      error: "MISSING_ENV",
      message: "ยังไม่ได้ตั้งค่า AITT_TOKEN ใน Environment Variables ของ Netlify"
    });
  }

  const headers = event.headers || {};
  const providedPin = (
    headers["x-app-pin"] ||
    headers["X-App-Pin"] ||
    (event.queryStringParameters && event.queryStringParameters.pin) ||
    ""
  ).trim();

  if (!providedPin || !safeEqual(providedPin, appPin)) {
    return jsonResponse(401, {
      error: "PIN_INVALID",
      message: "รหัส PIN ไม่ถูกต้อง"
    });
  }

  // Extract numeric case ID from query (?id=1479305) or path
  let caseId = (event.queryStringParameters && event.queryStringParameters.id) || "";
  if (!caseId && event.path) {
    const m = event.path.match(/(\d{5,12})$/);
    if (m) caseId = m[1];
  }
  caseId = String(caseId).trim();

  if (!/^\d{5,12}$/.test(caseId)) {
    return jsonResponse(400, {
      error: "INVALID_ID",
      message: "เลขเคสไม่ถูกต้อง (ต้องเป็นตัวเลข 5-12 หลัก)"
    });
  }

  const authHeader = /^Bearer\s+/i.test(rawToken) ? rawToken : `Bearer ${rawToken}`;

  try {
    const upstream = await fetch(`https://api.aittservice.com/api/casedetail/${encodeURIComponent(caseId)}`, {
      method: "GET",
      headers: {
        "Accept": "application/json",
        "Authorization": authHeader
      }
    });

    if (upstream.status === 401 || upstream.status === 403) {
      return jsonResponse(401, {
        error: "TOKEN_EXPIRED",
        message: "AITT_TOKEN หมดอายุ กรุณาอัปเดตค่า AITT_TOKEN ในหลังบ้าน Netlify"
      });
    }

    if (!upstream.ok) {
      return jsonResponse(upstream.status, {
        error: "UPSTREAM_ERROR",
        message: `ระบบ AITT ตอบกลับ HTTP ${upstream.status}`
      });
    }

    const data = await upstream.json();
    return jsonResponse(200, data);
  } catch (err) {
    return jsonResponse(502, {
      error: "FETCH_FAILED",
      message: `เชื่อมต่อระบบ AITT ไม่สำเร็จ: ${err.message}`
    });
  }
};
