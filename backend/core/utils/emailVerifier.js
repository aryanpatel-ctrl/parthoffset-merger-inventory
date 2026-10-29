const dns = require('dns').promises;
const net = require('net');

/**
 * Verify if an email address is deliverable
 * @param {string} email - Recipient email address
 * @returns {Promise<boolean>} Resolves to true if deliverable, throws error if not
 */
async function verifyEmailDeliverability(email) {
  if (!email || typeof email !== 'string') {
    throw new Error('Invalid email input');
  }

  const trimmedEmail = email.trim();
  const formatRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!formatRegex.test(trimmedEmail)) {
    throw new Error('Invalid email format');
  }

  const domain = trimmedEmail.split('@')[1];

  // 1. DNS MX Records Check
  let mxRecords;
  try {
    mxRecords = await dns.resolveMx(domain);
  } catch (dnsErr) {
    throw new Error(`Domain ${domain} has no valid MX records`);
  }

  if (!mxRecords || mxRecords.length === 0) {
    throw new Error(`Domain ${domain} has no valid MX records`);
  }

  // Sort MX records by priority (lowest priority number is highest priority server)
  mxRecords.sort((a, b) => a.priority - b.priority);
  const targetMxHost = mxRecords[0].exchange;

  // 2. SMTP Handshake Check (Port 25)
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(25, targetMxHost);
    socket.setTimeout(4000); // 4 seconds timeout

    let step = 0;
    let hasResolved = false;

    const endSocket = (success, errorMsg) => {
      if (hasResolved) return;
      hasResolved = true;
      try {
        socket.write('QUIT\r\n');
      } catch (e) {}
      socket.end();
      if (success) {
        resolve(true);
      } else {
        reject(new Error(errorMsg));
      }
    };

    socket.on('connect', () => {
      // Socket connected, wait for greeting
    });

    socket.on('data', (data) => {
      const response = data.toString();
      const code = parseInt(response.substring(0, 3));

      // Handle SMTP errors (codes starting with 5xx represent permanent failures)
      if (code >= 500 && code < 600) {
        return endSocket(false, `Mailbox unavailable: SMTP code ${code} - ${response.substring(4).trim()}`);
      }

      if (step === 0) {
        // Greeting received, send EHLO
        socket.write('EHLO localhost\r\n');
        step = 1;
      } else if (step === 1) {
        // EHLO response received, send MAIL FROM
        const sender = process.env.SMTP_USER || 'mailer@parthoffset.com';
        socket.write(`MAIL FROM:<${sender}>\r\n`);
        step = 2;
      } else if (step === 2) {
        // MAIL FROM response received, send RCPT TO
        socket.write(`RCPT TO:<${trimmedEmail}>\r\n`);
        step = 3;
      } else if (step === 3) {
        // RCPT TO response received. Since we didn't get a 5xx error, it is valid!
        endSocket(true);
      }
    });

    socket.on('error', (err) => {
      // Connection errors (e.g. timeout, port 25 blocked)
      // Since many networks block outbound port 25, we log the error and fallback to MX record check
      console.warn(`SMTP ping connection failed for ${trimmedEmail}: ${err.message}. Falling back to DNS MX record verification.`);
      endSocket(true);
    });

    socket.on('timeout', () => {
      console.warn(`SMTP ping connection timed out for ${trimmedEmail}. Falling back to DNS MX record verification.`);
      endSocket(true);
    });
  });
}

module.exports = { verifyEmailDeliverability };
