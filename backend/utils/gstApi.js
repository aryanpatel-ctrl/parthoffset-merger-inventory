const axios = require("axios");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const gstSessions = {};

// Helper to parse cookies from Set-Cookie header
function parseCookies(setCookieHeader) {
    if (!setCookieHeader) return {};
    const cookies = {};
    const headers = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
    headers.forEach(header => {
        const parts = header.split(';')[0].split('=');
        if (parts.length >= 2) {
            const key = parts[0].trim();
            const value = parts.slice(1).join('=').trim();
            cookies[key] = value;
        }
    });
    return cookies;
}

// Helper to stringify cookie object
function stringifyCookies(cookieObj) {
    return Object.entries(cookieObj)
        .map(([key, value]) => `${key}=${value}`)
        .join("; ");
}

/**
 * Fetches a new captcha and initializes a session with the GST portal.
 */
async function getCaptcha() {
    try {
        const sessionId = crypto.randomUUID();
        const headers = {
            "User-Agent": "python-requests/2.31.0",
            "Accept": "*/*",
            "Accept-Encoding": "gzip, deflate",
            "Connection": "keep-alive",
            "Referer": "https://services.gst.gov.in/services/searchtp",
        };

        let sessionCookies = {};

        // 1. Initial call to set cookies
        const initialResponse = await axios.get("https://services.gst.gov.in/services/searchtp", {
            headers: headers
        });

        const cookies1 = parseCookies(initialResponse.headers["set-cookie"]);
        sessionCookies = { ...sessionCookies, ...cookies1 };

        // 2. Fetch captcha with the accumulated cookies
        const captchaResponse = await axios.get("https://services.gst.gov.in/services/captcha", {
            headers: {
                ...headers,
                "Cookie": stringifyCookies(sessionCookies),
            },
            responseType: "arraybuffer",
        });

        const cookies2 = parseCookies(captchaResponse.headers["set-cookie"]);
        sessionCookies = { ...sessionCookies, ...cookies2 };

        const contentType = captchaResponse.headers["content-type"] || "image/png";
        
        if (!contentType.includes("image") && !contentType.includes("octet-stream")) {
            const errorText = Buffer.from(captchaResponse.data).toString();
            console.error("Captcha fetch failed. Content-Type:", contentType);
            return { status: false, message: "Failed to fetch captcha image" };
        }

        const captchaBase64 = Buffer.from(captchaResponse.data).toString("base64");

        // Save session with all accumulated cookies
        gstSessions[sessionId] = {
            cookies: sessionCookies,
            lastUsed: Date.now(),
        };

        return {
            status: true,
            sessionId: sessionId,
            image: `data:image/png;base64,${captchaBase64}`,
        };
    } catch (error) {
        console.error("Error in getCaptcha:", error.message);
        return { status: false, message: `Error in fetching captcha: ${error.message}` };
    }
}

/**
 * Submits the GSTIN and captcha to fetch taxpayer details.
 */
async function getGSTDetails(sessionId, gstin, captcha) {
    try {
        const session = gstSessions[sessionId];
        if (!session) {
            return { status: false, message: "Invalid or expired session id" };
        }

        const headers = {
            "User-Agent": "python-requests/2.31.0",
            "Content-Type": "application/json",
            "Cookie": stringifyCookies(session.cookies),
            "Accept": "application/json, text/plain, */*",
            "Accept-Encoding": "gzip, deflate",
            "Referer": "https://services.gst.gov.in/services/searchtp",
        };

        const response = await axios.post(
            "https://services.gst.gov.in/services/api/search/taxpayerDetails",
            {
                gstin: gstin,
                captcha: captcha,
            },
            { headers }
        );

        console.log("Portal Response Headers:", response.headers);
        console.log("Portal Response Data:", response.data);

        // Update cookies if server sent new ones
        const newCookies = parseCookies(response.headers["set-cookie"]);
        session.cookies = { ...session.cookies, ...newCookies };
        session.lastUsed = Date.now();

        // Check for error in response data even if HTTP status is 200
        if (response.data && (response.data.error || response.data.error_msg || (response.data.status_cd === "0"))) {
             return { 
                status: false, 
                message: response.data.message || response.data.error_msg || "Invalid Captcha or GST No.",
                data: response.data 
            };
        }

        return { status: true, data: response.data };
    } catch (error) {
        let errorMessage = "Error in fetching GST Details";
        if (error.response?.data) {
            errorMessage = error.response.data.message || error.response.data.error_msg || errorMessage;
        } else if (error.message) {
            errorMessage = error.message;
        }
        
        console.error("Error in getGSTDetails:", errorMessage);
        return {
            status: false,
            message: errorMessage,
        };
    }
}

// Cleanup old sessions every hour
setInterval(() => {
    const now = Date.now();
    for (const id in gstSessions) {
        if (now - gstSessions[id].lastUsed > 3600000) {
            delete gstSessions[id];
        }
    }
}, 3600000);

module.exports = {
    getCaptcha,
    getGSTDetails,
};
