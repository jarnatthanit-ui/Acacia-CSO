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

function isPdfFilename(name) {
  return /\.pdf$/i.test(String(name || "").trim());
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
  const action = String(qs.action || "list").trim().toLowerCase();

  try {
    // Action 1: Download / proxy PDF binary (Upload File or e-CSO PDF)
    if (action === "download") {
      const type = String(qs.type || "").trim().toLowerCase();
      const id = String(qs.id || "").trim();
      if (!id || !/^[a-zA-Z0-9._-]+$/.test(id)) {
        return jsonResponse(400, { error: "INVALID_ID", message: "รหัสไฟล์ไม่ถูกต้อง" });
      }

      let upstreamUrl = "";
      if (type === "upload") {
        upstreamUrl = `https://api.aittservice.com/api/upload-file/download_uploadfile/${encodeURIComponent(id)}`;
      } else if (type === "ecso") {
        upstreamUrl = `https://api.aittservice.com/api/hpi/download-cso/${encodeURIComponent(id)}`;
      } else {
        return jsonResponse(400, { error: "INVALID_TYPE", message: "รองรับเฉพาะ type=upload หรือ type=ecso" });
      }

      const resp = await fetch(upstreamUrl, {
        method: "GET",
        headers: {
          "Accept": "application/pdf, application/octet-stream, */*",
          "Authorization": authHeader
        }
      });

      if (resp.status === 401 || resp.status === 403) {
        return jsonResponse(401, {
          error: "TOKEN_EXPIRED",
          message: "AITT_TOKEN หมดอายุ กรุณาอัปเดตค่า AITT_TOKEN ในหลังบ้าน Netlify"
        });
      }
      if (!resp.ok) {
        return jsonResponse(resp.status, {
          error: "UPSTREAM_ERROR",
          message: `ดาวน์โหลดไฟล์ไม่สำเร็จ (HTTP ${resp.status})`
        });
      }

      const buf = Buffer.from(await resp.arrayBuffer());
      const contentType = resp.headers.get("content-type") || "application/pdf";
      const isPdfMagic = buf.length >= 4 && buf.subarray(0, 4).toString("ascii") === "%PDF";

      if (!isPdfMagic && !contentType.toLowerCase().includes("pdf")) {
        return jsonResponse(404, {
          error: "NOT_PDF",
          message: "ไฟล์ที่ดึงได้ไม่ใช่ไฟล์ PDF"
        });
      }

      return {
        statusCode: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Cache-Control": "no-store"
        },
        body: buf.toString("base64"),
        isBase64Encoded: true
      };
    }

    // Action 2: List available PDF files for a case (Upload File + e-CSO)
    const maincaseId = String(qs.maincase_id || "").trim();
    const subcaseId = String(qs.subcase_id || "").trim();
    const caseLabel = String(qs.case_id || maincaseId || "").trim();

    if (!maincaseId && !subcaseId) {
      return jsonResponse(400, {
        error: "INVALID_ID",
        message: "ต้องระบุ maincase_id หรือ subcase_id"
      });
    }

    const files = [];

    // 2A. Check Upload File attachments on maincase_id
    if (maincaseId && /^\d{4,12}$/.test(maincaseId)) {
      const upResp = await fetch(
        `https://api.aittservice.com/api/upload-file/${encodeURIComponent(maincaseId)}`,
        {
          method: "GET",
          headers: {
            "Accept": "application/json",
            "Authorization": authHeader
          }
        }
      );

      if (upResp.status === 401 || upResp.status === 403) {
        return jsonResponse(401, {
          error: "TOKEN_EXPIRED",
          message: "AITT_TOKEN หมดอายุ กรุณาอัปเดตค่า AITT_TOKEN ในหลังบ้าน Netlify"
        });
      }

      if (upResp.ok) {
        const upData = await upResp.json().catch(() => []);
        const rows = Array.isArray(upData)
          ? upData
          : Array.isArray(upData && upData.data)
            ? upData.data
            : [];

        for (const item of rows) {
          if (!item || !item.file_id) continue;
          const storeName = String(item.file_store_name || "").trim();
          const descName = String(item.file_name || "").trim();
          const extMatch = storeName.match(/\.([a-zA-Z0-9]{2,5})$/);
          const isImage = extMatch && /^(jpg|jpeg|png|gif|webp|bmp|heic)$/i.test(extMatch[1]);
          const isPdf = isPdfFilename(storeName) || isPdfFilename(descName) || (!extMatch && !isImage);
          if (!isPdf) continue;

          files.push({
            key: `upload:${item.file_id}`,
            type: "upload",
            id: String(item.file_id),
            label: descName || storeName || `ไฟล์แนบ #${item.file_id}`,
            file_store_name: storeName,
            uploaded_by: item.name_en || "",
            default_checked: true,
            case_label: caseLabel
          });
        }
      }
    }

    // 2B. Check e-CSO PDF on subcase_id (verify it actually returns a valid PDF)
    if (subcaseId && /^\d{4,12}$/.test(subcaseId)) {
      try {
        const ecsoResp = await fetch(
          `https://api.aittservice.com/api/hpi/download-cso/${encodeURIComponent(subcaseId)}`,
          {
            method: "GET",
            headers: {
              "Accept": "application/pdf, */*",
              "Authorization": authHeader
            }
          }
        );
        if (ecsoResp.ok) {
          const ct = (ecsoResp.headers.get("content-type") || "").toLowerCase();
          const buf = Buffer.from(await ecsoResp.arrayBuffer());
          const isPdfMagic = buf.length >= 4 && buf.subarray(0, 4).toString("ascii") === "%PDF";
          if (isPdfMagic || ct.includes("pdf")) {
            files.push({
              key: `ecso:${subcaseId}`,
              type: "ecso",
              id: subcaseId,
              label: `e-CSO PDF (${caseLabel || subcaseId})`,
              file_store_name: `${caseLabel || subcaseId}-ecso.pdf`,
              uploaded_by: "Hybrid Pro e-CSO",
              default_checked: false,
              case_label: caseLabel
            });
          }
        }
      } catch (e) {
        // Ignore e-CSO check error if unavailable for this case
      }
    }

    return jsonResponse(200, {
      maincase_id: maincaseId,
      subcase_id: subcaseId,
      total: files.length,
      files
    });
  } catch (err) {
    return jsonResponse(502, {
      error: "FETCH_FAILED",
      message: `เชื่อมต่อระบบ AITT ไม่สำเร็จ: ${err.message}`
    });
  }
};
