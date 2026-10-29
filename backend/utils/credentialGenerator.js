/**
 * Generates a unique username based on Name and Designation.
 * Format: [name]_[designation][3rdigit]
 * Example: shubhdave_helper320
 */
const generateUsername = (name, designationName) => {
    const cleanName = name.replace(/\s+/g, "").toLowerCase();
    const cleanDesignation = designationName.replace(/\s+/g, "").toLowerCase();
    const randomDigits = Math.floor(100 + Math.random() * 900); // 3 digits: 100-999
    return `${cleanName}_${cleanDesignation}${randomDigits}`;
};

/**
 * Generates a secure random password.
 * 8-12 chars, 1 uppercase, 1 special, no spaces.
 */
const generatePassword = () => {
    const length = Math.floor(Math.random() * (12 - 8 + 1)) + 8;
    const uppercase = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const lowercase = "abcdefghijklmnopqrstuvwxyz";
    const digits = "0123456789";
    const specialChars = "@#$%&!*()_+=-";
    const allChars = uppercase + lowercase + digits + specialChars;

    let password = "";
    // Ensure at least one of each required type to match Signin.jsx rules
    password += uppercase[Math.floor(Math.random() * uppercase.length)];
    password += lowercase[Math.floor(Math.random() * lowercase.length)];
    password += digits[Math.floor(Math.random() * digits.length)];
    password += specialChars[Math.floor(Math.random() * specialChars.length)];

    // Fill the rest
    for (let i = password.length; i < length; i++) {
        password += allChars[Math.floor(Math.random() * allChars.length)];
    }

    // Shuffle the password
    return password.split('').sort(() => 0.5 - Math.random()).join('');
};

module.exports = {
    generateUsername,
    generatePassword,
};
