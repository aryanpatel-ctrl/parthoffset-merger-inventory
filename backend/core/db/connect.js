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
            await mongoose.connect(process.env.MONGO_URI, options);
            console.log("Database connection established.");
            return;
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
};

module.exports = connectDB;