const { default: mongoose } = require("mongoose");
const dns = require("dns");

const connectDB = async (retryCount = 5) => {
    const options = {
        serverSelectionTimeoutMS: 5000, // Timeout after 5s instead of 30s
    };

    const maskedURI = process.env.MONGO_URI ? process.env.MONGO_URI.replace(/:([^@]+)@/, ':****@') : 'UNDEFINED';

    for (let i = 1; i <= retryCount; i++) {
        try {
            console.log(`Attempting to connect to database (Attempt ${i}/${retryCount})...`);
            // MONGO_DB_NAME (optional): another database on the same cluster, e.g. the live test database;
            // unset = the database named in MONGO_URI
            const dbName = process.env.MONGO_DB_NAME || undefined;
            await mongoose.connect(process.env.MONGO_URI, { ...options, ...(dbName ? { dbName } : {}) });
            console.log(`Database connection established (database: ${mongoose.connection.name}).`);
            break;
        } catch (error) {
            console.error(`Database connection failed (Attempt ${i}/${retryCount}):`, error.message);

            // Fallback: If DNS resolution fails (querySrv ECONNREFUSED / ENOTFOUND), switch Node to Google & Cloudflare DNS
            if (error.message && (error.message.includes('querySrv') || error.message.includes('ECONNREFUSED') || error.message.includes('ENOTFOUND'))) {
                try {
                    dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4', '1.0.0.1']);
                } catch (dnsErr) {
                    console.warn("Notice: Custom DNS servers could not be set:", dnsErr.message);
                }
            }

            if (i === retryCount) {
                console.error("All connection attempts failed. URI:", maskedURI);
                process.exit(1);
            }
            console.log("Retrying in 5 seconds...");
            await new Promise(resolve => setTimeout(resolve, 5000));
        }
    }

    // REQUIRED_DB_NAME (optional; set where the app is started, e.g. deploy/ecosystem.config.js): the only database
    // this server may run on. Without it, a missing or mistyped MONGO_DB_NAME starts the app on the database MONGO_URI
    // names (on a shared cluster, the real one) and nobody notices; with it the app refuses to start instead.
    // Checked outside the retry loop: a refusal is final, not a connection error to try again.
    const required = (process.env.REQUIRED_DB_NAME || '').trim();
    if (required && mongoose.connection.name !== required) {
        console.error(`Refusing to start: connected to database "${mongoose.connection.name}", but this server must use "${required}" (REQUIRED_DB_NAME). Check MONGO_DB_NAME in the settings.`);
        await mongoose.disconnect().catch(() => {});
        process.exit(1);
    }
};

module.exports = connectDB;