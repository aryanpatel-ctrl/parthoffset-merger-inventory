import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Text,
} from "@chakra-ui/react";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { FaArrowLeft, FaCheckCircle, FaEnvelope, FaInfoCircle, FaPaperPlane, FaSpinner } from "react-icons/fa";
import { Helmet } from "react-helmet";
import { authService } from "../../../api/services";
import Logo from "@/assets/logo.svg";

export default function ForgotPassword() {
  const { showError, showSuccess } = useCustomToast();
  const navigate = useNavigate();

  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showSuccessModal, setShowSuccessModal] = useState(false);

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

  React.useEffect(() => {
    const slideInterval = setInterval(() => {
      setCurrentSlide((prev) => (prev + 1) % carouselSlides.length);
    }, 5000);
    return () => clearInterval(slideInterval);
  }, []);

  const validateEmail = (email) => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email) return "Email is required";
    if (!emailRegex.test(email)) return "Please enter a valid email address";
    return "";
  };

  const handleEmailChange = (e) => {
    setEmail(e.target.value);
    if (emailError) setEmailError("");
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    const error = validateEmail(email);
    if (error) {
      setEmailError(error);
      return;
    }

    setLoading(true);
    try {
      const response = await authService.forgotPassword(email);
      if (response.status) {
        showSuccess("Success", "Password reset link sent to your email");
        setShowSuccessModal(true);
        setEmail(""); // Clear field so button becomes disabled again
      }
    } catch (err) {
      showError("Error", err?.message || "Failed to send reset link");
    } finally {
      setLoading(false);
    }
  };

  // Button enabled only if email is not empty
  const isSubmitEnabled = email.trim() !== "";

  return (
    <>
      <Helmet>
        <title>Forgot Password | ParthOffset ERP</title>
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

          /* Right Side - Forgot Password Form */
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

          .info-box {
            background: #f0f9ff;
            border: 1px solid #bae6fd;
            border-radius: 12px;
            padding: 16px;
            margin-bottom: 25px;
            display: flex;
            align-items: flex-start;
            gap: 12px;
          }

          .info-box i {
            color: #0369a1;
            font-size: 20px;
            margin-top: 2px;
          }

          .info-text {
            font-size: 13px;
            color: #0369a1;
            line-height: 1.6;
            margin: 0;
          }

          .reset-button-custom {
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

          .reset-button-custom:disabled {
            opacity: 0.8;
            cursor: not-allowed;
          }

          .back-link {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            color: #64748b;
            font-size: 14px;
            font-weight: 500;
            text-decoration: none;
            transition: all 0.3s ease;
            margin-top: 20px;
            cursor: pointer;
          }

          .back-link:hover {
            color: #667eea;
            gap: 12px;
          }

          .back-link i {
            font-size: 12px;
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

          {/* Right Side - Forgot Password Form */}
          <div className="login-section">
            <div className="login-header">
              <img src={Logo} alt="Parth Offset Logo" className="logo-img" />
            </div>

            <div className="welcome-section">
              <h1 className="welcome-text">Forgot Password?</h1>
              <p className="subtitle">
                No worries! Enter your email address and we'll send you a link to reset your password.
              </p>
            </div>

            <div className="info-box">
              <i className="ri"><FaInfoCircle /></i>
              <p className="info-text">
                You'll receive an email with a secure link to reset your password. 
                The link will expire in 24 hours for security reasons.
              </p>
            </div>

            <form onSubmit={handleSubmit} className="login-form">
              <div className="form-group">
                <label className="form-label-text">
                  <i className="ri"><FaEnvelope /></i>
                  Email Address
                </label>
                <input
                  type="email"
                  className="form-input-custom"
                  placeholder="Enter your registered email address"
                  value={email}
                  onChange={handleEmailChange}
                  required
                  autoFocus
                />
                {emailError && (
                  <p style={{ color: "#ef4444", fontSize: "12px", marginTop: "6px", marginBottom: 0 }}>
                    {emailError}
                  </p>
                )}
              </div>

              <button
                type="submit"
                className="reset-button-custom"
                disabled={!isSubmitEnabled || loading}
              >
                {loading ? (
                  <><i className="ri ri-spin"><FaSpinner /></i> Sending Reset Link...</>
                ) : (
                  <>Send Reset Link <i className="ri"><FaPaperPlane /></i></>
                )}
              </button>

              <div style={{ textAlign: "center", marginTop: "20px" }}>
                <a 
                  className="back-link"
                  onClick={() => navigate("/admin/sign-in")}
                >
                  <i className="ri"><FaArrowLeft /></i>
                  Back to Sign In
                </a>
              </div>
            </form>

            <div className="login-footer-section">
              <div className="features-list">
                <div className="feature-item">
                  <i className="ri"><FaCheckCircle /></i>
                  <span>Secure Reset</span>
                </div>
                <div className="feature-item">
                  <i className="ri"><FaCheckCircle /></i>
                  <span>24h Link Validity</span>
                </div>
                <div className="feature-item">
                  <i className="ri"><FaCheckCircle /></i>
                  <span>Instant Delivery</span>
                </div>
              </div>
              <p style={{ fontSize: "12px", color: "#94a3b8", textAlign: "center", margin: 0 }}>
                © {new Date().getFullYear()} ParthOffset ERP • Version 1.0
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Success Modal
      <Modal 
        isOpen={showSuccessModal} 
        onClose={() => setShowSuccessModal(false)} 
        isCentered
        closeOnOverlayClick={false}
      >
        <ModalOverlay />
        <ModalContent borderRadius="2xl" p={4}>
          <ModalHeader color="green.500" fontSize="2xl" fontWeight="bold">
            <i className="ri" style={{ marginRight: '10px' }}><FaCheckCircle /></i>
            Reset Link Sent
          </ModalHeader>
          <ModalBody>
            <Text mb={4}>
              We have sent a password reset link to <strong>{email}</strong>.
            </Text>
            <Text fontSize="sm" color="gray.600">
              Please check your inbox (and spam folder) and follow the instructions.
              The link will expire in 24 hours.
            </Text>
          </ModalBody>
          <ModalFooter>
            <Button
              colorScheme="blue"
              onClick={() => {
                setShowSuccessModal(false);
              }}
            >
              OK
            </Button>
            <Button
              variant="ghost"
              ml={3}
              onClick={() => {
                setShowSuccessModal(false);
                navigate("/admin/sign-in");
              }}
            >
              Go to Sign In
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal> */}
    </>
  );
}
