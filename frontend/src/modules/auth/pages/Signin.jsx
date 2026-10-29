import {
  Box,
  Flex,
  VStack,
  Text,
  Image,
  Input,
  Button,
  FormControl,
  FormLabel,
  Checkbox,
} from "@chakra-ui/react";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { EmailIcon, LockIcon, ViewIcon, ViewOffIcon } from "@chakra-ui/icons";
import {
  InputGroup,
  InputLeftElement,
  InputRightElement,
} from "@chakra-ui/react";
import Logo from "@/assets/logo.svg";
import { FaArrowRight, FaCheck, FaCheckCircle, FaKey, FaLock, FaShieldAlt, FaSpinner, FaUser } from "react-icons/fa";
import { Helmet } from "react-helmet";
import { authService } from "../../../api/services";

export default function SignInPage() {
  const { showError, showSuccess } = useCustomToast();
  const navigate = useNavigate();

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [usernameError, setUsernameError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [submitEnabled, setSubmitEnabled] = useState(false);
  const [loading, setLoading] = useState(false);

  // States for first-time password change form
  const [requirePassChange, setRequirePassChange] = useState(false);
  const [tempToken, setTempToken] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrentPass, setShowCurrentPass] = useState(false);
  const [showNewPass, setShowNewPass] = useState(false);
  const [showConfirmPass, setShowConfirmPass] = useState(false);
  const [errors, setErrors] = useState({});

  // Check for remembered username on mount
  // User requested custom flow: DO NOT auto-populate on mount.
  // Instead, populate only when the "Remember Me" checkbox is clicked.
  useEffect(() => {
    // Keep this empty so we don't auto-populate fields
  }, []);

  // Carousel content from user snippet
  const carouselSlides = [
    {
      tag: "WORKFLOW",
      title: "Complete Order Management",
      desc: "Streamline your entire printing workflow from order reception to final delivery with our comprehensive management system.",
      img: "https://images.unsplash.com/photo-1586939735472-c24cb4621c43?w=800&q=80"
    },
    {
      tag: "DESIGN",
      title: "Advanced Artwork System",
      desc: "Manage artwork approvals, revisions, and finalization seamlessly with integrated design workflow tools.",
      img: "https://images.pexels.com/photos/3782226/pexels-photo-3782226.jpeg?w=800&q=80"
    },
    {
      tag: "PRODUCTION",
      title: "Job Sheet & Card Generation",
      desc: "Automated job sheet preparation and card generation for efficient production planning and tracking.",
      img: "https://images.unsplash.com/photo-1581508512961-0e3b9524db40?w=800&q=80"
    },
    {
      tag: "ANALYTICS",
      title: "Real-Time Reporting",
      desc: "Access comprehensive reports and analytics to make data-driven decisions for your printing business.",
      img: "https://images.unsplash.com/photo-1608222351212-18fe0ec7b13b?w=800&q=80"
    },
    {
      tag: "SECURITY",
      title: "Role-Based Access Control",
      desc: "Secure your operations with granular permission management for different user roles and responsibilities.",
      img: "https://images.pexels.com/photos/8000539/pexels-photo-8000539.jpeg?w=800&q=80"
    }
  ];

  const [currentSlide, setCurrentSlide] = useState(0);
  const slideInterval = useRef(null);

  useEffect(() => {
    slideInterval.current = setInterval(() => {
      setCurrentSlide((prev) => (prev + 1) % carouselSlides.length);
    }, 5000);

    return () => clearInterval(slideInterval.current);
  }, []);

  // Password rules
  const passwordRules = {
    length: (pwd) => pwd.length >= 8,
    uppercase: (pwd) => /[A-Z]/.test(pwd),
    special: (pwd) => /[@#$%&!*()_+=\-\[\]{};:'",.<>?/\\|`~]/.test(pwd),
    noSpace: (pwd) => !/\s/.test(pwd),
  };

  const validateForm = (usernameVal, passwordVal) => {
    const getPasswordErrorMessage = (pwd) => {
      if (!pwd) return "";
      if (!passwordRules.length(pwd)) return "Password must be at least 8 - 12 characters";
      if (!passwordRules.uppercase(pwd)) return "Must include at least one uppercase letter";
      if (!passwordRules.special(pwd)) return "Must include at least one special character";
      return "";
    };

    const pwdError = getPasswordErrorMessage(passwordVal);
    // Don't set error message while typing

    setSubmitEnabled(usernameVal.trim() && !pwdError && passwordVal);
  };

  const handleUsernameChange = (e) => {
    setUsername(e.target.value);
    setUsernameError("");
    validateForm(e.target.value, password);
  };

  const handlePasswordChange = (e) => {
    const val = e.target.value.replace(/\s/g, "");
    setPassword(val);
    setPasswordError("");
    validateForm(username, val);
  };

  // Grabs current geolocation coords (best-effort). Resolves to null if
  // permission denied, unsupported, or timed out — login proceeds either
  // way; backend decides if geo is required for this particular user.
  const getGeoCoords = async () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return null;
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) =>
          resolve({
            latitude: pos.coords?.latitude,
            longitude: pos.coords?.longitude,
            accuracy: pos.coords?.accuracy,
          }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
      );
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    // Show inline errors for empty fields
    let hasError = false;
    if (!username.trim()) {
      setUsernameError("Enter your username");
      hasError = true;
    }
    if (!password) {
      setPasswordError("Enter your password");
      hasError = true;
    } else {
      const getPasswordErrorMessage = (pwd) => {
        if (!passwordRules.length(pwd)) return "Password must be at least 8 - 12 characters";
        if (!passwordRules.uppercase(pwd)) return "Must include at least one uppercase letter";
        if (!passwordRules.special(pwd)) return "Must include at least one special character";
        return "";
      };
      const pwdError = getPasswordErrorMessage(password);
      if (pwdError) {
        setPasswordError(pwdError);
        hasError = true;
      }
    }
    if (hasError) return;

    setLoading(true);
    try {
      const coords = await getGeoCoords();

      console.log("[LOGIN DEBUG CLIENT] Sending login request for:", username);
      const response = await authService.login({
        userName: username,
        password,
        latitude: coords?.latitude ?? null,
        longitude: coords?.longitude ?? null,
        accuracy: coords?.accuracy ?? null,
      });
      console.log("[LOGIN DEBUG CLIENT] Received login response:", response);

      // Intercept and handle first-time password change on same page
      if (response.status && response.requirePasswordChange) {
        console.log("[LOGIN DEBUG CLIENT] Forced password change required. Switching form.");
        setRequirePassChange(true);
        setTempToken(response.tempToken);
        setCurrentPassword(password); // Pre-fill with the temporary password just entered
        setLoading(false);
        return;
      }

      if (response.status) {
        console.log("[LOGIN DEBUG CLIENT] Login success. Redirecting to dashboard.");
        // Handle remember me
        if (rememberMe) {
          localStorage.setItem("rememberedUsername", username);
          localStorage.setItem("rememberedPassword", btoa(password));
        } else {
          localStorage.removeItem("rememberedUsername");
          localStorage.removeItem("rememberedPassword");
        }
        
        // Token is already stored by authService.login
        window.location.href = "/admin/dashboard";
      } else {
        console.log("[LOGIN DEBUG CLIENT] Login failed status is false. Msg:", response?.message);
        const errMsg = (response?.message || "").toLowerCase();
        if (errMsg.includes("location") || errMsg.includes("office") || errMsg.includes("wi-fi") || errMsg.includes("access denied")) {
          showError("Login Blocked", response?.message || "Location verification failed.");
        } else if (errMsg.includes("user not found") || errMsg.includes("username")) {
          setUsernameError("Invalid credentials");
          setPasswordError("Invalid credentials");
        } else if (errMsg.includes("password")) {
          setPasswordError("Invalid credentials");
          setUsernameError("");
        }
      }
    } catch (err) {
      console.error("[LOGIN DEBUG CLIENT] Login request exception:", err);
      const apiMessage = err?.data?.message || err?.message || "Login failed. Please try again.";
      const errMsg = apiMessage.toLowerCase();
      if (err.status === 403 || errMsg.includes("location") || errMsg.includes("office") || errMsg.includes("wi-fi") || errMsg.includes("access denied")) {
        showError("Login Blocked", apiMessage);
      } else if (errMsg.includes("user not found") || errMsg.includes("username")) {
        setUsernameError("Invalid credentials");
        setPasswordError("Invalid credentials");
      } else if (errMsg.includes("password")) {
        setPasswordError("Invalid credentials");
        setUsernameError("");
      } else {
        showError("Login Failed", apiMessage);
      }
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordChangeSubmit = async (e) => {
    e.preventDefault();

    const errs = {};
    if (!currentPassword) errs.currentPassword = "Current password is required";
    
    // validate new password against existing rules
    const getNewPasswordErrorMessage = (pwd) => {
      if (!pwd) return "New password is required";
      if (!passwordRules.length(pwd)) return "Password must be at least 8-12 characters";
      if (!passwordRules.uppercase(pwd)) return "Must include at least one uppercase letter";
      if (!passwordRules.special(pwd)) return "Must include at least one special character";
      return "";
    };
    const npErr = getNewPasswordErrorMessage(newPassword);
    if (npErr) errs.newPassword = npErr;

    if (!confirmPassword) {
      errs.confirmPassword = "Please confirm your new password";
    } else if (newPassword !== confirmPassword) {
      errs.confirmPassword = "Passwords do not match";
    }

    if (newPassword && currentPassword && newPassword === currentPassword) {
      errs.newPassword = "New password must be different from your temporary password";
    }

    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      return;
    }
    setErrors({});

    setLoading(true);
    try {
      const response = await authService.firstTimeChangePassword({
        tempToken,
        currentPassword,
        newPassword,
      });

      if (response.status) {
        // Clear the auto-logged-in session so the user must sign in manually
        try {
          await authService.logout();
        } catch (logoutErr) {
          console.error("[LOGIN DEBUG CLIENT] Failed to clear temp login session:", logoutErr);
        }

        showSuccess("Password Updated", "Your password has been changed successfully. Please sign in with your new password.");
        
        // Handle remember me with new password if rememberMe is enabled
        if (rememberMe) {
          localStorage.setItem("rememberedUsername", username);
          localStorage.setItem("rememberedPassword", btoa(newPassword));
        }

        // Reset first-time change states and redirect user back to standard login form
        setRequirePassChange(false);
        setPassword("");
        setNewPassword("");
        setCurrentPassword("");
        setConfirmPassword("");
        setTempToken(null);
      } else {
        showError("Update Failed", response?.message || "Could not update password");
      }
    } catch (err) {
      showError("Error", err?.message || "Something went wrong");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Helmet>
        <title>Sign In | ParthOffset ERP</title>
      </Helmet>

      <style>
        {`
          /* react-icons inside the old Font Awesome <i> slots (Font Awesome CDN no longer loaded) */
          .ri { display: inline-flex; align-items: center; vertical-align: -0.125em; font-style: normal; }
          .ri-spin svg { animation: ri-spin 1s linear infinite; }
          @keyframes ri-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
          .login-body-wrapper {
            font-family: 'Poppins', sans-serif;
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: clamp(10px, 2vh, 20px) 0;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 50%, #f093fb 100%);
            width: 100%;
          }

          .login-container {
            display: flex;
            max-width: 1250px;
            width: 100%;
            background: #FFFFFF;
            border-radius: 24px;
            overflow: hidden;
            box-shadow: 0 30px 90px rgba(102, 126, 234, 0.4);
            max-height: 94vh;
          }

          /* Left Side - Image Carousel */
          .carousel-section {
            flex: 1.2;
            position: relative;
            overflow: hidden;
            display: flex;
          }

          .carousel-overlay {
            position: absolute;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: linear-gradient(135deg, rgba(102, 126, 234, 0.85) 0%, rgba(118, 75, 162, 0.85) 100%);
            z-index: 1;
          }

          .carousel-slide {
            position: absolute;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            opacity: 0;
            transition: opacity 1.2s ease-in-out;
            background-size: cover;
            background-position: center;
            background-repeat: no-repeat;
          }

          .carousel-slide.active {
            opacity: 1;
          }

          .slide-content {
            position: absolute;
            bottom: 80px;
            left: 0;
            right: 0;
            padding: 0 50px;
            z-index: 2;
            animation: slideUp 0.8s ease-out;
            text-align: left;
          }

          @keyframes slideUp {
            from {
                opacity: 0;
                transform: translateY(30px);
            }
            to {
                opacity: 1;
                transform: translateY(0);
            }
          }

          .slide-tag {
            display: inline-block;
            padding: 8px 20px;
            background: rgba(255, 255, 255, 0.25);
            backdrop-filter: blur(10px);
            border-radius: 50px;
            color: #FFFFFF;
            font-size: 13px;
            font-weight: 600;
            text-transform: uppercase;
            letter-spacing: 1px;
            margin-bottom: 20px;
            border: 1px solid rgba(255, 255, 255, 0.3);
          }

          .slide-title {
            font-size: 32px;
            font-weight: 700;
            color: #FFFFFF;
            margin-bottom: 12px;
            line-height: 1.2;
            text-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
          }

          .slide-description {
            font-size: 17px;
            color: rgba(255, 255, 255, 0.95);
            line-height: 1.7;
            max-width: 500px;
            text-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
          }

          .carousel-indicators {
            position: absolute;
            bottom: 30px;
            left: 50px;
            display: flex;
            gap: 10px;
            z-index: 3;
          }

          .indicator {
            width: 10px;
            height: 10px;
            border-radius: 50%;
            background: rgba(255, 255, 255, 0.4);
            cursor: pointer;
            transition: all 0.4s ease;
            border: 2px solid transparent;
          }

          .indicator.active {
            background: #FFFFFF;
            width: 40px;
            border-radius: 5px;
          }

          /* Right Side - Login Form */
          .login-section {
            flex: 1;
            padding: 30px 50px;
            display: flex;
            flex-direction: column;
            justify-content: center;
            background: #FFFFFF;
            overflow-y: auto;
          }

          .login-header {
            display: flex;
            justify-content: center;
            align-items: center;
            margin-bottom: 25px;
          }

          .logo-img {
            max-width: 200px;
            height: auto;
          }

          .header-badge {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 6px 12px;
            background: linear-gradient(135deg, #e0f2fe 0%, #dbeafe 100%);
            border-radius: 50px;
            color: #0369a1;
            font-size: 12px;
            font-weight: 600;
          }

          .welcome-section {
            margin-bottom: 25px;
            text-align: left;
          }

          .welcome-text {
            font-size: 28px;
            font-weight: 700;
            color: #1e293b;
            margin-bottom: 5px;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            background-clip: text;
          }

          .subtitle {
            font-size: 14px;
            color: #64748b;
            line-height: 1.5;
          }

          .form-group {
            margin-bottom: 18px;
            text-align: left;
          }

          .form-label-text {
            display: none; /* Hide the labels as requested */
          }

          .input-icon {
            position: absolute;
            left: 18px;
            top: 50%;
            transform: translateY(-50%);
            color: #667eea;
            font-size: 16px;
            z-index: 10;
            pointer-events: none;
          }

          .form-input-custom {
            width: 100%;
            padding: 12px 16px 12px 48px; /* Increased left padding for icon */
            border: 2px solid #e2e8f0;
            border-radius: 12px;
            font-size: 14px;
            color: #1e293b;
            transition: all 0.3s ease;
            background: #f8fafc;
            font-family: 'Poppins', sans-serif;
          }

          .form-input-custom:focus {
            outline: none;
            border-color: #667eea;
            background: #FFFFFF;
            box-shadow: 0 0 0 4px rgba(102, 126, 234, 0.1);
            transform: translateY(-2px);
          }

          .form-footer {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 20px;
          }

          .remember-me {
            display: flex;
            align-items: center;
            gap: 8px;
          }

          .forgot-password {
            font-size: 14px;
            color: #667eea;
            text-decoration: none;
            font-weight: 600;
            transition: color 0.3s ease;
          }

          .login-button-custom {
            width: 100%;
            padding: 14px;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            color: #FFFFFF;
            border: none;
            border-radius: 12px;
            font-size: 15px;
            font-weight: 600;
            cursor: pointer;
            transition: all 0.3s ease;
            box-shadow: 0 8px 24px rgba(102, 126, 234, 0.4);
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 10px;
            font-family: 'Poppins', sans-serif;
            position: relative;
            overflow: hidden;
          }

          .login-button-custom:disabled {
            opacity: 0.7;
            cursor: pointer;
          }

          .login-button-custom:disabled:hover {
            transform: translateY(-2px) scale(1.02);
            background: linear-gradient(135deg, #4c51bf 0%, #553c9a 100%);
            box-shadow: 0 12px 28px rgba(0, 0, 0, 0.2);
            opacity: 1;
            font-size: 16px;
          }

          .login-footer-section {
            border-top: 1px solid #e2e8f0;
            padding-top: 15px;
            margin-top: 15px;
          }

          .features-list {
            display: flex;
            justify-content: space-around;
            margin-bottom: 20px;
            flex-wrap: wrap;
            gap: 15px;
          }

          .feature-item {
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 13px;
            color: #64748b;
            font-weight: 500;
          }

          .feature-item i {
            color: #10b981;
            font-size: 14px;
          }

          .form-label-inline {
            font-size: 12px;
            font-weight: 600;
            color: #475569;
            margin-bottom: 6px;
            display: block;
            text-align: left;
          }

          .form-badge-inline {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 6px 14px;
            background: #FEF3C7;
            border-radius: 50px;
            color: #B45309;
            font-size: 12px;
            font-weight: 600;
            margin-bottom: 16px;
          }

          @media (max-width: 950px) {
            .login-container { 
              flex-direction: column; 
              max-height: 95vh;
            }
            .carousel-section { min-height: 350px; }
            .slide-content { bottom: 60px; padding: 0 40px; }
            .slide-title { font-size: 28px; }
            .login-section { padding: 30px 40px; }
          }
          
          @media (max-height: 800px) {
            .login-container { max-height: 98vh; }
            .login-section { padding: 20px 40px; }
            .welcome-section { margin-bottom: 15px; }
            .login-header { margin-bottom: 20px; }
          }
        `}
      </style>

      <div className="login-body-wrapper">
        <div className="login-container">
          {/* Left Side - Image Carousel */}
          <div className="carousel-section">
            <div className="carousel-overlay"></div>
            {carouselSlides.map((slide, idx) => (
              <div
                key={idx}
                className={`carousel-slide ${idx === currentSlide ? "active" : ""}`}
                style={{ backgroundImage: `url('${slide.img}')` }}
              >
                <div className="slide-content">
                  <span className="slide-tag">{slide.tag}</span>
                  <h2 className="slide-title">{slide.title}</h2>
                  <p className="slide-description">{slide.desc}</p>
                </div>
              </div>
            ))}

            <div className="carousel-indicators">
              {carouselSlides.map((_, idx) => (
                <div
                  key={idx}
                  className={`indicator ${idx === currentSlide ? "active" : ""}`}
                  onClick={() => setCurrentSlide(idx)}
                ></div>
              ))}
            </div>
          </div>

          {/* Right Side - Login Form */}
          <div className="login-section">
            <div className="login-header">
              <img src={Logo} alt="Parth Offset Logo" className="logo-img" />
            </div>

            {requirePassChange ? (
              <>
                <div className="welcome-section">
                  <div className="form-badge-inline">
                    <i className="ri"><FaShieldAlt /></i> First-Time Setup Required
                  </div>
                  <h1 className="welcome-text">Set Your Password</h1>
                  <p className="subtitle">Welcome! For your security, please create a new password before accessing the ERP system.</p>
                </div>

                <div style={{
                  background: "#f0f4ff",
                  borderRadius: "10px",
                  padding: "12px 14px",
                  marginBottom: "20px",
                  fontSize: "12px",
                  color: "#475569",
                  textAlign: "left"
                }}>
                  <strong>Password Requirements:</strong>
                  <ul style={{ margin: "6px 0 0 16px", padding: 0 }}>
                    <li style={{ marginBottom: "3px" }}>8–12 characters long</li>
                    <li style={{ marginBottom: "3px" }}>At least one uppercase letter (A–Z)</li>
                    <li style={{ marginBottom: "3px" }}>At least one special character (@, #, $, %, etc.)</li>
                    <li style={{ marginBottom: "3px" }}>No spaces</li>
                  </ul>
                </div>

                <form onSubmit={handlePasswordChangeSubmit} className="login-form">
                  {/* Current Password */}
                  <div className="form-group">
                    <label className="form-label-inline">Current Password *</label>
                    <div style={{ position: "relative" }}>
                      <i className="ri input-icon"><FaLock /></i>
                      <input
                        type={showCurrentPass ? "text" : "password"}
                        className="form-input-custom"
                        placeholder="Enter current password"
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value.replace(/\s/g, ""))}
                        required
                      />
                      <div
                        style={{
                          position: "absolute",
                          right: "15px",
                          top: "50%",
                          transform: "translateY(-50%)",
                          cursor: "pointer",
                          color: "#64748b",
                          fontSize: "18px",
                          display: "flex",
                          alignItems: "center"
                        }}
                        onClick={() => setShowCurrentPass(!showCurrentPass)}
                      >
                        {showCurrentPass ? <ViewOffIcon /> : <ViewIcon />}
                      </div>
                    </div>
                    {errors.currentPassword && (
                      <Text color="red.500" fontSize="xs" mt={1}>{errors.currentPassword}</Text>
                    )}
                  </div>

                  {/* New Password */}
                  <div className="form-group">
                    <label className="form-label-inline">New Password *</label>
                    <div style={{ position: "relative" }}>
                      <i className="ri input-icon"><FaKey /></i>
                      <input
                        type={showNewPass ? "text" : "password"}
                        className="form-input-custom"
                        placeholder="Enter new password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value.replace(/\s/g, ""))}
                        required
                      />
                      <div
                        style={{
                          position: "absolute",
                          right: "15px",
                          top: "50%",
                          transform: "translateY(-50%)",
                          cursor: "pointer",
                          color: "#64748b",
                          fontSize: "18px",
                          display: "flex",
                          alignItems: "center"
                        }}
                        onClick={() => setShowNewPass(!showNewPass)}
                      >
                        {showNewPass ? <ViewOffIcon /> : <ViewIcon />}
                      </div>
                    </div>
                    {errors.newPassword && (
                      <Text color="red.500" fontSize="xs" mt={1}>{errors.newPassword}</Text>
                    )}
                  </div>

                  {/* Confirm Password */}
                  <div className="form-group">
                    <label className="form-label-inline">Confirm Password *</label>
                    <div style={{ position: "relative" }}>
                      <i className="ri input-icon"><FaCheckCircle /></i>
                      <input
                        type={showConfirmPass ? "text" : "password"}
                        className="form-input-custom"
                        placeholder="Confirm new password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value.replace(/\s/g, ""))}
                        required
                      />
                      <div
                        style={{
                          position: "absolute",
                          right: "15px",
                          top: "50%",
                          transform: "translateY(-50%)",
                          cursor: "pointer",
                          color: "#64748b",
                          fontSize: "18px",
                          display: "flex",
                          alignItems: "center"
                        }}
                        onClick={() => setShowConfirmPass(!showConfirmPass)}
                      >
                        {showConfirmPass ? <ViewOffIcon /> : <ViewIcon />}
                      </div>
                    </div>
                    {errors.confirmPassword && (
                      <Text color="red.500" fontSize="xs" mt={1}>{errors.confirmPassword}</Text>
                    )}
                  </div>

                  <button
                    type="submit"
                    className="login-button-custom"
                    disabled={loading}
                    style={{ marginTop: "10px" }}
                  >
                    {loading ? (
                      <><i className="ri ri-spin"><FaSpinner /></i> Updating Password...</>
                    ) : (
                      <>Update Password <i className="ri"><FaCheck /></i></>
                    )}
                  </button>
                </form>
              </>
            ) : (
              <>
                <div className="welcome-section">
                  <h1 className="welcome-text">Welcome Back!</h1>
                  <p className="subtitle">Sign in to access your printing management dashboard</p>
                </div>

                <form onSubmit={handleSubmit} className="login-form">
                  <div className="form-group">
                    <div style={{ position: "relative" }}>
                      <i className="ri input-icon"><FaUser /></i>
                      <input
                        type="text"
                        className="form-input-custom"
                        placeholder="Enter your username"
                        value={username}
                        onChange={handleUsernameChange}
                        style={usernameError ? { border: "1.5px solid #e53e3e", boxShadow: "0 0 0 1px #e53e3e" } : {}}
                      />
                    </div>
                    {usernameError && (
                      <Text color="red.500" fontSize="xs" mt={1}>{usernameError}</Text>
                    )}
                  </div>

                  <div className="form-group">
                    <div style={{ position: "relative" }}>
                      <i className="ri input-icon"><FaLock /></i>
                      <input
                        type={passwordVisible ? "text" : "password"}
                        className="form-input-custom"
                        placeholder="Enter your password"
                        value={password}
                        onChange={handlePasswordChange}
                        style={passwordError ? { border: "1.5px solid #e53e3e", boxShadow: "0 0 0 1px #e53e3e" } : {}}
                      />
                      <div
                        style={{
                          position: "absolute",
                          right: "15px",
                          top: "50%",
                          transform: "translateY(-50%)",
                          cursor: "pointer",
                          color: "#64748b",
                          fontSize: "18px",
                          display: "flex",
                          alignItems: "center"
                        }}
                        onClick={() => setPasswordVisible(!passwordVisible)}
                      >
                        {passwordVisible ? <ViewOffIcon /> : <ViewIcon />}
                      </div>
                    </div>
                    {passwordError && (
                      <Text color="red.500" fontSize="xs" mt={1}>{passwordError}</Text>
                    )}
                  </div>

                  <div className="form-footer">
                    <div className="remember-me">
                      <Checkbox 
                        colorScheme="blue" 
                        isChecked={rememberMe} 
                        onChange={(e) => {
                          const isChecked = e.target.checked;
                          setRememberMe(isChecked);
                          
                          // If user checks the box and fields are empty, pull from storage
                          if (isChecked && !username) {
                            const savedUser = localStorage.getItem("rememberedUsername");
                            const savedPass = localStorage.getItem("rememberedPassword");
                            
                            if (savedUser) {
                              setUsername(savedUser);
                              let pwd = password;
                              if (savedPass) {
                                try {
                                  pwd = atob(savedPass);
                                  setPassword(pwd);
                                } catch (err) {}
                              }
                              // Validate so submit button enables
                              validateForm(savedUser, pwd);
                            }
                          }
                        }}
                      >
                        Remember me
                      </Checkbox>
                    </div>
                    <Button
                      variant="link"
                      className="forgot-password"
                      onClick={() => navigate("/admin/forgotpassword")}
                    >
                      Forgot Password?
                    </Button>
                  </div>

                  <button
                    type="submit"
                    className="login-button-custom"
                    disabled={loading}
                  >
                    {loading ? (
                      <><i className="ri ri-spin"><FaSpinner /></i> Signing In...</>
                    ) : (
                      <>Sign In <i className="ri"><FaArrowRight /></i></>
                    )}
                  </button>
                </form>
              </>
            )}

            <div className="login-footer-section">
              <div className="features-list">
                <div className="feature-item">
                  <i className="ri"><FaCheckCircle /></i>
                  <span>Secure Access</span>
                </div>
                <div className="feature-item">
                  <i className="ri"><FaCheckCircle /></i>
                  <span>Real-Time Job Tracking</span>
                </div>
                <div className="feature-item">
                  <i className="ri"><FaCheckCircle /></i>
                  <span>Cloud Based</span>
                </div>
              </div>
              {/* <div style={{ textAlign: "center", fontSize: "13px", color: "#64748b" }}>
                Need help? <a href="mailto:support@parthoffset.com" style={{ color: "#667eea", fontWeight: "600", textDecoration: "none" }}>Contact Support</a>
              </div> */}
              <Text fontSize="xs" color="gray.400" mt={4} textAlign="center">
                © {new Date().getFullYear()} ParthOffset ERP • Version 1.0
              </Text>
            </div>
          </div>
        </div>
      </div>


    </>
  );
}