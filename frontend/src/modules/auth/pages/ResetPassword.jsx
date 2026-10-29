import {
  Box,
  Flex,
  VStack,
  Text,
  Image,
  Button,
  Checkbox,
} from "@chakra-ui/react";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { useState, useEffect, useRef } from "react";
import { FaArrowRight, FaCheckCircle, FaLock, FaSpinner } from "react-icons/fa";
import { Helmet } from "react-helmet";
import { useNavigate, useParams } from "react-router-dom";
import { ViewIcon, ViewOffIcon } from "@chakra-ui/icons";
import Logo from "@/assets/logo.svg";
import { authService } from "../../../api/services";

export default function ResetPassword() {
  const { token } = useParams();
  const { showError, showSuccess } = useCustomToast();
  const navigate = useNavigate();

  // Form state
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [confirmError, setConfirmError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitEnabled, setSubmitEnabled] = useState(false);
  const [oldPassword, setOldPassword] = useState("");

  // Carousel content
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

  // Validate form on every change
  useEffect(() => {
    const pwdError = !password
      ? ""
      : !passwordRules.length(password)
      ? "Password must be at least 8 - 12 characters"
      : !passwordRules.uppercase(password)
      ? "Must include at least one uppercase letter"
      : !passwordRules.special(password)
      ? "Must include at least one special character"
      : "";

    setPasswordError(pwdError);

    const confirmErr =
      confirmPassword && password !== confirmPassword
        ? "Passwords do not match"
        : "";
    setConfirmError(confirmErr);

    setSubmitEnabled(
      password &&
        !pwdError &&
        confirmPassword &&
        password === confirmPassword
    );
  }, [password, confirmPassword]);

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (!submitEnabled) {
      showError("Validation Error", "Please fix the errors before submitting.");
      return;
    }

    setLoading(true);
    try {
      const response = await authService.resetPassword({ token, password });
      
      if (response.status) {
        setOldPassword(password);

        showSuccess("Password Changed", "You can now sign in with your new password.");
        navigate("/admin/sign-in");
      }
    } catch (err) {
      const errMsg = err.data?.message || err.response?.data?.message || err.message || "Something went wrong";
      showError("Error", errMsg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Helmet>
        <title>Reset Password | ParthOffset ERP</title>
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
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 14px;
            font-weight: 600;
            color: #334155;
            margin-bottom: 10px;
          }

          .form-label-text i {
            color: #667eea;
            font-size: 15px;
          }

          .form-input-custom {
            width: 100%;
            padding: 12px 16px;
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

          .forgot-password {
            font-size: 14px;
            color: #667eea;
            text-decoration: none;
            font-weight: 600;
            transition: color 0.3s ease;
            background: none;
            border: none;
            cursor: pointer;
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
            opacity: 0.8;
            cursor: not-allowed;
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

          {/* Right Side - Reset Password Form */}
          <div className="login-section">
            <div className="login-header">
              <img src={Logo} alt="Parth Offset Logo" className="logo-img" />
            </div>

            <div className="welcome-section">
              <h1 className="welcome-text">Set New Password</h1>
              <p className="subtitle">
                Please enter and confirm your new password below.
              </p>
            </div>

            <form onSubmit={handleSubmit} className="login-form">
              {/* New Password Field */}
              <div className="form-group">
                <label className="form-label-text">
                  <i className="ri"><FaLock /></i>
                  New Password
                </label>
                <div style={{ position: "relative" }}>
                  <input
                    type={showPassword ? "text" : "password"}
                    className="form-input-custom"
                    placeholder="Enter new password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value.replace(/\s/g, ""))}
                    required
                  />
                  <div
                    style={{
                      position: "absolute",
                      right: "15px",
                      top: "50%",
                      transform: "translateY(-50%)",
                      cursor: "pointer",
                      color: "#94a3b8"
                    }}
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? <ViewOffIcon /> : <ViewIcon />}
                  </div>
                </div>
                {/* ✅ ALL ERRORS SHOW HERE - Password validation + Old password same error */}
                {passwordError && (
                  <Text color="red.500" fontSize="xs" mt={1}>
                    {passwordError}
                  </Text>
                )}
              </div>

              {/* Confirm Password Field */}
              <div className="form-group">
                <label className="form-label-text">
                  <i className="ri"><FaLock /></i>
                  Confirm Password
                </label>
                <div style={{ position: "relative" }}>
                  <input
                    type={showConfirm ? "text" : "password"}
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
                      color: "#94a3b8"
                    }}
                    onClick={() => setShowConfirm(!showConfirm)}
                  >
                    {showConfirm ? <ViewOffIcon /> : <ViewIcon />}
                  </div>
                </div>
                {confirmError && (
                  <Text color="red.500" fontSize="xs" mt={1}>
                    {confirmError}
                  </Text>
                )}
              </div>

              {/* Link back to Sign In */}
              <div className="form-footer">
                <div></div>
                <button
                  type="button"
                  className="forgot-password"
                  onClick={() => navigate("/admin/sign-in")}
                >
                  ← Back to Sign In
                </button>
              </div>

              <button
                type="submit"
                className="login-button-custom"
                disabled={!submitEnabled || loading}
              >
                {loading ? (
                  <><i className="ri ri-spin"><FaSpinner /></i> Updating...</>
                ) : (
                  <>Change Password <i className="ri"><FaArrowRight /></i></>
                )}
              </button>
            </form>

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