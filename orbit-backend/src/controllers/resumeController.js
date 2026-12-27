import pdf from "pdf-parse";
import Resume from "../models/Resume.js";
import {
  canUploadResume,
  decrementUploadCount,
} from "./paymentController.js";
import { GoogleGenAI } from "@google/genai";

// ==========================================
// UPLOAD RESUME + AI ANALYSIS
// ==========================================

export const uploadResume = async (req, res) => {
  try {
    console.log("📧 Upload request received");

    // Check authentication first
    if (!req.user) {
      return res.status(401).json({
        message: "User not authenticated. Please login again.",
      });
    }

    console.log("🔑 User ID:", req.user.id);

    console.log(
      "📁 File:",
      req.file
        ? {
            name: req.file.originalname,
            size: req.file.size,
          }
        : "No file"
    );

    // Check upload permission
    const uploadCheck = await canUploadResume(req.user.id);

    if (!uploadCheck.allowed) {
      console.log("❌ Upload denied:", uploadCheck.reason);

      return res.status(403).json({
        message: uploadCheck.reason,
        requiresPayment: true,
        currentPlan: uploadCheck.currentPlan,
        uploadsRemaining: uploadCheck.uploadsRemaining,
      });
    }

    console.log("✅ Upload allowed for plan:", uploadCheck.plan);

    // Validate PDF
    if (!req.file) {
      return res.status(400).json({
        message: "No file uploaded. Please select a PDF resume.",
      });
    }

    if (!req.file.buffer) {
      return res.status(400).json({
        message: "File upload failed. Please try again.",
      });
    }

    // Extract Job Description
    const jobDescription =
      typeof req.body?.jobDescription === "string"
        ? req.body.jobDescription.trim()
        : "";

    if (jobDescription.length > 10000) {
      return res.status(400).json({
        message: "Job description cannot exceed 10000 characters.",
      });
    }

    console.log("📄 Processing PDF...");

    const data = await pdf(req.file.buffer);
    const text = data.text?.trim();

    if (!text) {
      return res.status(400).json({
        message:
          "No readable text found in this PDF. Please upload a text-based PDF resume.",
      });
    }

    console.log("✅ PDF processed successfully");

    // ==========================================
    // AI ANALYSIS VARIABLES
    // ==========================================

    let atsScore = 0;
    let extractedSkills = [];
    let experience = "Not specified";
    let suggestions = [];

    let matchingSkills = [];
    let missingSkills = [];
    let jobMatchPercentage = null;
    let jobTitle = "";

    // ==========================================
    // GEMINI AI ANALYSIS
    // ==========================================

    console.log("🤖 Analyzing resume with Gemini AI...");

    try {
      if (!process.env.GEMINI_API_KEY) {
        throw new Error(
          "GEMINI_API_KEY is missing from environment variables."
        );
      }

      const ai = new GoogleGenAI({
        apiKey: process.env.GEMINI_API_KEY,
      });

      const jobDescriptionInstructions = jobDescription
        ? `
JOB DESCRIPTION ANALYSIS:

Compare the candidate's resume with the following job description.

Job Description:
${jobDescription.substring(0, 10000)}

Also provide:

5. The job title mentioned or most suitable in the job description.
6. Skills from the job description that are also present in the resume.
7. Skills required by the job description but missing from the resume.
8. Overall job match percentage from 0 to 100.

Important:
- matchingSkills must contain skills found in BOTH the resume and job description.
- missingSkills must contain skills required by the job description but not found in the resume.
- Do not mark a skill as present unless the resume supports it.
- Calculate jobMatchPercentage based on relevant required skills.
- Do not invent experience, qualifications, or skills.
`
        : `
No job description was provided.

For this case:
- matchingSkills must be an empty array.
- missingSkills must be an empty array.
- jobMatchPercentage must be null.
- jobTitle must be an empty string.
`;

      const prompt = `
You are an expert ATS (Applicant Tracking System) analyzer and career guidance assistant.

Analyze the following resume carefully.

Provide:

1. ATS Score from 0 to 100 based on resume quality, formatting, skills and relevance.
2. Technical and soft skills found in the resume.
3. Total experience, including internships if mentioned.
4. 3 to 5 specific and actionable resume improvement suggestions.

${jobDescriptionInstructions}

Return ONLY valid JSON.

Use exactly this JSON structure:

{
  "atsScore": 85,
  "skills": ["React", "Node.js", "JavaScript"],
  "experience": "2 years",
  "suggestions": [
    "Add measurable achievements to work experience",
    "Include relevant technical projects"
  ],
  "jobTitle": "Full Stack Developer",
  "matchingSkills": ["React", "Node.js"],
  "missingSkills": ["Docker", "AWS"],
  "jobMatchPercentage": 75
}

Resume Text:
${text.substring(0, 15000)}
`;

      const response = await ai.models.generateContent({
        model: "gemini-3.5-flash-lite",
        contents: prompt,
        config: {
          temperature: 0.2,
          responseMimeType: "application/json",
        },
      });

      const responseText = response.text;

      if (!responseText) {
        throw new Error("Gemini returned an empty response.");
      }

      // Parse AI JSON response
      let parsedData;

      try {
        const cleanResponse = responseText
          .replace(/```json/gi, "")
          .replace(/```/g, "")
          .trim();

        parsedData = JSON.parse(cleanResponse);
      } catch (parseError) {
        console.error("❌ Failed to parse Gemini response:", responseText);

        throw new Error("Invalid JSON format returned by AI.");
      }

      // Validate and normalize AI response
      atsScore = Number(parsedData.atsScore);

      if (!Number.isFinite(atsScore)) {
        atsScore = 0;
      }

      atsScore = Math.max(0, Math.min(100, atsScore));

      extractedSkills = Array.isArray(parsedData.skills)
        ? parsedData.skills.filter(
            (skill) => typeof skill === "string" && skill.trim()
          )
        : [];

      experience =
        typeof parsedData.experience === "string"
          ? parsedData.experience
          : "Not specified";

      suggestions = Array.isArray(parsedData.suggestions)
        ? parsedData.suggestions.filter(
            (item) => typeof item === "string"
          )
        : [];

      if (jobDescription) {
        jobTitle =
          typeof parsedData.jobTitle === "string"
            ? parsedData.jobTitle
            : "";

        matchingSkills = Array.isArray(parsedData.matchingSkills)
          ? parsedData.matchingSkills.filter(
              (skill) => typeof skill === "string"
            )
          : [];

        missingSkills = Array.isArray(parsedData.missingSkills)
          ? parsedData.missingSkills.filter(
              (skill) => typeof skill === "string"
            )
          : [];

        const matchPercentage = Number(
          parsedData.jobMatchPercentage
        );

        jobMatchPercentage = Number.isFinite(matchPercentage)
          ? Math.max(0, Math.min(100, matchPercentage))
          : 0;
      }

      console.log("✅ Gemini AI analysis complete.");
      console.log("📊 ATS Score:", atsScore);
      console.log("🧠 Skills detected:", extractedSkills.length);

      if (jobDescription) {
        console.log("🎯 Job Title:", jobTitle);
        console.log("✅ Matching Skills:", matchingSkills.length);
        console.log("❌ Missing Skills:", missingSkills.length);
        console.log("📈 Job Match:", jobMatchPercentage);
      }
    } catch (aiError) {
      console.error("❌ Gemini AI analysis failed:", aiError.message);
      console.error("Full Gemini Error:", aiError);

      return res.status(502).json({
        message: "AI resume analysis failed. Please try again.",
        error:
          process.env.NODE_ENV === "development"
            ? aiError.message
            : undefined,
      });
    }

    // ==========================================
    // GENERATE ROADMAP
    // ==========================================

    const roadmap = generatePersonalizedRoadmap(
      extractedSkills,
      atsScore
    );

    const completedSteps = roadmap.filter(
      (step) => step.status === "completed"
    ).length;

    const roadmapProgress = roadmap.length
      ? Math.min(
          100,
          (completedSteps / roadmap.length) * 100
        )
      : 0;

    const jobsMatched = Math.floor(
      (atsScore / 100) * extractedSkills.length * 2
    );

    const uniqueSkills = [
      ...new Set(extractedSkills.map((skill) => skill.trim())),
    ];

    // ==========================================
    // SAVE RESUME IN DATABASE
    // ==========================================

    console.log("💾 Saving resume to database...");

    const savedResume = await Resume.create({
      user: req.user.id,
      extractedSkills: uniqueSkills,
      readinessScore: atsScore,
      roadmapProgress: Math.round(roadmapProgress),
      jobsMatched,
    });

    console.log("✅ Resume saved successfully:", savedResume._id);

    // Decrement upload count after successful analysis and save
    await decrementUploadCount(req.user.id);

    // ==========================================
    // SEND RESPONSE TO FRONTEND
    // ==========================================

    return res.status(200).json({
      message: "Resume processed successfully",

      resumeId: savedResume._id,

      atsScore,
      skills: uniqueSkills,
      experience,
      suggestions,

      roadmapProgress: Math.round(roadmapProgress),
      jobsMatched,

      // Missing Skills Detection
      matchingSkills,
      missingSkills,

      // Job Description Analysis
      jobTitle,
      jobMatchPercentage,

      jobDescriptionProvided: Boolean(jobDescription),
    });
  } catch (error) {
    console.error("❌ Resume upload error:", error);

    console.error("Error details:", {
      message: error.message,
      stack: error.stack,
    });

    return res.status(500).json({
      message: "Resume processing failed: " + error.message,
      error:
        process.env.NODE_ENV === "development"
          ? error.message
          : undefined,
    });
  }
};

// ==========================================
// GET MY RESUMES
// ==========================================

export const getMyResumes = async (req, res) => {
  try {
    const latestResume = await Resume.findOne({
      user: req.user.id,
    }).sort({ createdAt: -1 });

    const resumes = await Resume.find({
      user: req.user.id,
    }).sort({ createdAt: -1 });

    const transformedResumes = resumes.map((resume) => ({
      ...resume.toObject(),
      atsScore: resume.readinessScore,
      skills: resume.extractedSkills,
      roadmapProgress: resume.roadmapProgress,
      jobsMatched: resume.jobsMatched,
    }));

    if (!latestResume) {
      return res.json({
        latestResume: null,
        resumes: transformedResumes,
      });
    }

    return res.json({
      latestResume: {
        ...latestResume.toObject(),
        atsScore: latestResume.readinessScore,
        skills: latestResume.extractedSkills,
        roadmapProgress: latestResume.roadmapProgress,
        jobsMatched: latestResume.jobsMatched,
      },
      resumes: transformedResumes,
    });
  } catch (error) {
    console.error(error);

    return res.status(500).json({
      message: "Failed to fetch resumes",
    });
  }
};

// ==========================================
// GENERATE ROADMAP
// ==========================================

export const generateRoadmap = async (req, res) => {
  try {
    const latestResume = await Resume.findOne({
      user: req.user.id,
    }).sort({ createdAt: -1 });

    if (!latestResume) {
      return res.status(404).json({
        message: "No resume found. Please upload a resume first.",
      });
    }

    const skills = latestResume.extractedSkills;
    const atsScore = latestResume.readinessScore;

    const roadmap = generatePersonalizedRoadmap(
      skills,
      atsScore
    );

    return res.json({
      roadmap,
      currentSkills: skills,
      atsScore,
      totalSteps: roadmap.length,
      completedSteps: roadmap.filter(
        (step) => step.status === "completed"
      ).length,
    });
  } catch (error) {
    console.error(error);

    return res.status(500).json({
      message: "Failed to generate roadmap",
    });
  }
};

// ==========================================
// PERSONALIZED ROADMAP HELPER
// ==========================================

function generatePersonalizedRoadmap(skills, atsScore) {
  const userSkillsLower = skills.map((s) =>
    s.toLowerCase()
  );

  const allSteps = [
    {
      id: 1,
      title: "Programming Fundamentals",
      description:
        "Master basic programming concepts, variables, loops, and functions",
      estimatedTime: "2-4 weeks",
      difficulty: "Beginner",
      requiredSkills: [],
      status: hasAnySkill(userSkillsLower, [
        "python",
        "java",
        "c++",
        "javascript",
        "typescript",
        "go",
        "rust",
      ])
        ? "completed"
        : "current",
      resources: [
        "Codecademy",
        "FreeCodeCamp",
        "CS50",
        "The Odin Project",
      ],
    },
    {
      id: 2,
      title: "Data Structures & Algorithms",
      description:
        "Learn arrays, linked lists, trees, graphs, and algorithmic thinking",
      estimatedTime: "6-8 weeks",
      difficulty: "Intermediate",
      requiredSkills: [
        "python",
        "java",
        "c++",
        "javascript",
        "dsa",
        "algorithms",
      ],
      status: hasAnySkill(userSkillsLower, [
        "dsa",
        "algorithms",
        "data structures",
      ])
        ? "completed"
        : hasAnySkill(userSkillsLower, [
            "python",
            "java",
            "c++",
            "javascript",
          ])
        ? "current"
        : "locked",
      resources: [
        "LeetCode",
        "HackerRank",
        "GeeksforGeeks",
        "AlgoExpert",
      ],
    },
    {
      id: 3,
      title: "Web Development Basics",
      description:
        "HTML, CSS, JavaScript fundamentals and responsive design",
      estimatedTime: "4-6 weeks",
      difficulty: "Beginner",
      requiredSkills: [],
      status: hasAnySkill(userSkillsLower, [
        "html",
        "css",
        "javascript",
        "react",
        "angular",
        "vue",
      ])
        ? "completed"
        : "current",
      resources: [
        "MDN Web Docs",
        "CSS Tricks",
        "JavaScript.info",
        "Frontend Masters",
      ],
    },
    {
      id: 4,
      title: "Frontend Framework Mastery",
      description:
        "Deep dive into React, Vue, or Angular with state management",
      estimatedTime: "6-8 weeks",
      difficulty: "Intermediate",
      requiredSkills: [
        "react",
        "angular",
        "vue",
        "next.js",
        "svelte",
      ],
      status: hasAnySkill(userSkillsLower, [
        "react",
        "angular",
        "vue",
        "next.js",
      ])
        ? "completed"
        : hasAnySkill(userSkillsLower, [
            "html",
            "css",
            "javascript",
          ])
        ? "current"
        : "locked",
      resources: [
        "React Documentation",
        "Vue Mastery",
        "Angular University",
        "Next.js Docs",
      ],
    },
    {
      id: 5,
      title: "Backend Development",
      description:
        "Server-side programming with Node.js, Express, databases, and APIs",
      estimatedTime: "6-8 weeks",
      difficulty: "Intermediate",
      requiredSkills: [
        "node.js",
        "express.js",
        "django",
        "flask",
        "spring",
        "ruby on rails",
      ],
      status: hasAnySkill(userSkillsLower, [
        "node.js",
        "express.js",
        "django",
        "flask",
        "spring",
      ])
        ? "completed"
        : hasAnySkill(userSkillsLower, [
            "node.js",
            "python",
            "java",
            "javascript",
          ])
        ? "current"
        : "locked",
      resources: [
        "Node.js Docs",
        "Express.js Guide",
        "MongoDB University",
        "API Design",
      ],
    },
    {
      id: 6,
      title: "Database Management",
      description:
        "SQL and NoSQL databases, query optimization, and data modeling",
      estimatedTime: "4-6 weeks",
      difficulty: "Intermediate",
      requiredSkills: [
        "mongodb",
        "sql",
        "postgresql",
        "mysql",
        "redis",
        "cassandra",
      ],
      status: hasAnySkill(userSkillsLower, [
        "mongodb",
        "sql",
        "postgresql",
        "mysql",
      ])
        ? "completed"
        : hasAnySkill(userSkillsLower, [
            "node.js",
            "python",
            "java",
          ])
        ? "current"
        : "locked",
      resources: [
        "SQLBolt",
        "MongoDB Docs",
        "PostgreSQL Tutorial",
        "Database Design",
      ],
    },
    {
      id: 7,
      title: "Cloud & DevOps Fundamentals",
      description:
        "Learn AWS, Docker, Kubernetes, and deployment strategies",
      estimatedTime: "6-8 weeks",
      difficulty: "Intermediate",
      requiredSkills: [
        "aws",
        "azure",
        "google cloud",
        "docker",
        "kubernetes",
        "terraform",
      ],
      status: hasAnySkill(userSkillsLower, [
        "aws",
        "azure",
        "docker",
        "kubernetes",
      ])
        ? "completed"
        : hasAnySkill(userSkillsLower, [
            "aws",
            "azure",
            "google cloud",
          ])
        ? "current"
        : "locked",
      resources: [
        "AWS Free Tier",
        "Docker Hub",
        "Kubernetes Docs",
        "DevOps Roadmap",
      ],
    },
    {
      id: 8,
      title: "Version Control & Collaboration",
      description:
        "Git workflows, GitHub, and team collaboration best practices",
      estimatedTime: "2-3 weeks",
      difficulty: "Beginner",
      requiredSkills: [
        "git",
        "github",
        "gitlab",
        "bitbucket",
      ],
      status: hasAnySkill(userSkillsLower, [
        "git",
        "github",
        "gitlab",
      ])
        ? "completed"
        : "current",
      resources: [
        "Git Tutorial",
        "GitHub Skills",
        "Atlassian Git",
        "Git Flow",
      ],
    },
    {
      id: 9,
      title: "Machine Learning & AI",
      description:
        "Introduction to ML concepts, algorithms, and neural networks",
      estimatedTime: "8-12 weeks",
      difficulty: "Advanced",
      requiredSkills: [
        "python",
        "machine learning",
        "deep learning",
        "tensorflow",
        "pytorch",
        "pandas",
      ],
      status: hasAnySkill(userSkillsLower, [
        "machine learning",
        "deep learning",
        "tensorflow",
        "pytorch",
      ])
        ? "completed"
        : hasAnySkill(userSkillsLower, [
            "python",
            "data science",
            "artificial intelligence",
          ])
        ? "current"
        : "locked",
      resources: [
        "Coursera ML",
        "Fast.ai",
        "TensorFlow Tutorials",
        "PyTorch Docs",
      ],
    },
    {
      id: 10,
      title: "System Design & Architecture",
      description:
        "Design scalable systems, microservices, and distributed applications",
      estimatedTime: "8-10 weeks",
      difficulty: "Advanced",
      requiredSkills: [
        "node.js",
        "python",
        "java",
        "sql",
        "mongodb",
        "system design",
        "microservices",
      ],
      status: hasAnySkill(userSkillsLower, [
        "system design",
        "microservices",
        "architecture",
      ])
        ? "completed"
        : hasAllSkills(userSkillsLower, [
            "node.js",
            "python",
            "sql",
            "mongodb",
          ]) && atsScore > 70
        ? "current"
        : "locked",
      resources: [
        "System Design Primer",
        "Designing Data-Intensive Apps",
        "Grokking System Design",
        "Alex Xu Blog",
      ],
    },
    {
      id: 11,
      title: "Full-Stack Integration",
      description:
        "Build complete applications with frontend, backend, and deployment",
      estimatedTime: "8-10 weeks",
      difficulty: "Advanced",
      requiredSkills: [
        "react",
        "node.js",
        "mongodb",
        "aws",
        "docker",
      ],
      status: hasAllSkills(userSkillsLower, [
        "react",
        "node.js",
        "mongodb",
      ]) && hasAnySkill(userSkillsLower, [
        "aws",
        "docker",
      ])
        ? "completed"
        : hasAllSkills(userSkillsLower, [
            "react",
            "node.js",
            "mongodb",
          ])
        ? "current"
        : "locked",
      resources: [
        "Full Stack Open",
        "MERN Stack Tutorial",
        "Deployment Guides",
        "Cloud Architecture",
      ],
    },
    {
      id: 12,
      title: "Interview Preparation",
      description:
        "Technical interviews, behavioral questions, and problem-solving strategies",
      estimatedTime: "4-6 weeks",
      difficulty: "Intermediate",
      requiredSkills: [
        "dsa",
        "algorithms",
        "system design",
      ],
      status: atsScore > 75 ? "current" : "locked",
      resources: [
        "Interview Cake",
        "Pramp",
        "LeetCode Interview Prep",
        "Glassdoor Interview Questions",
      ],
    },
    {
      id: 13,
      title: "Specialization Tracks",
      description:
        "Deep dive into your chosen domain: Cloud, ML, or Web Development",
      estimatedTime: "10-12 weeks",
      difficulty: "Advanced",
      requiredSkills: [],
      status: atsScore > 80 ? "current" : "locked",
      resources: generateSpecializationResources(
        userSkillsLower
      ),
    },
  ];

  return allSteps;
}

// ==========================================
// SKILL HELPERS
// ==========================================

function hasAnySkill(userSkills, skills) {
  return skills.some((skill) =>
    userSkills.includes(skill.toLowerCase())
  );
}

function hasAllSkills(userSkills, skills) {
  if (skills.length === 0) return true;

  return skills.every((skill) =>
    userSkills.includes(skill.toLowerCase())
  );
}

// ==========================================
// SPECIALIZATION RESOURCES
// ==========================================

function generateSpecializationResources(userSkills) {
  const resources = [];

  if (
    hasAnySkill(userSkills, [
      "aws",
      "azure",
      "google cloud",
    ])
  ) {
    resources.push(
      "AWS Solutions Architect",
      "Azure Developer",
      "Google Cloud Professional"
    );
  }

  if (
    hasAnySkill(userSkills, [
      "machine learning",
      "deep learning",
      "tensorflow",
    ])
  ) {
    resources.push(
      "ML Specialization",
      "Deep Learning Course",
      "AI Engineer Path"
    );
  }

  if (
    hasAnySkill(userSkills, [
      "react",
      "angular",
      "vue",
      "next.js",
    ])
  ) {
    resources.push(
      "Frontend Masters",
      "React Advanced Patterns",
      "UI/UX Design"
    );
  }

  if (
    hasAnySkill(userSkills, [
      "node.js",
      "express",
      "django",
      "spring",
    ])
  ) {
    resources.push(
      "Backend Architecture",
      "API Design",
      "Microservices Course"
    );
  }

  return resources.length > 0
    ? resources
    : [
        "Career Development",
        "Industry Certifications",
        "Open Source Contributions",
      ];
}

// ==========================================
// JOB MATCHING HELPER
// ==========================================

function generateJobMatches(userSkills, atsScore) {
  const jobOpportunities = [
    {
      id: "frontend-dev-google",
      title: "Frontend Developer",
      company: "Google",
      location: "Remote",
      requiredSkills: [
        "react",
        "javascript",
        "html",
        "css",
        "redux",
        "typescript",
        "webpack",
        "git",
      ],
      minAtsScore: 70,
      applyLink:
        "https://www.google.com/about/careers/applications/jobs/results/?q=Frontend%20Developer",
      description:
        "Develop and maintain user-facing features using modern frontend technologies.",
    },
    {
      id: "backend-eng-amazon",
      title: "Backend Engineer",
      company: "Amazon",
      location: "Bangalore",
      requiredSkills: [
        "java",
        "spring",
        "microservices",
        "aws",
        "sql",
        "docker",
        "kubernetes",
        "git",
      ],
      minAtsScore: 75,
      applyLink:
        "https://www.amazon.jobs/en/search?base_query=Backend%20Engineer",
      description:
        "Design, build, and maintain scalable backend services and APIs.",
    },
    {
      id: "ai-engineer-microsoft",
      title: "AI Engineer",
      company: "Microsoft",
      location: "Hyderabad",
      requiredSkills: [
        "python",
        "machine learning",
        "deep learning",
        "tensorflow",
        "pytorch",
        "azure",
        "nlp",
        "git",
      ],
      minAtsScore: 80,
      applyLink:
        "https://jobs.careers.microsoft.com/global/en/search?q=AI%20Engineer",
      description:
        "Build and deploy machine learning models and AI-powered applications.",
    },
    {
      id: "fullstack-meta",
      title: "Full Stack Developer",
      company: "Meta",
      location: "Menlo Park",
      requiredSkills: [
        "react",
        "node.js",
        "javascript",
        "python",
        "sql",
        "graphql",
        "git",
      ],
      minAtsScore: 75,
      applyLink:
        "https://www.metacareers.com/jobs/?q=Full%20Stack%20Developer",
      description:
        "Build end-to-end applications across frontend, backend, and infrastructure.",
    },
    {
      id: "devops-netflix",
      title: "DevOps Engineer",
      company: "Netflix",
      location: "Los Gatos",
      requiredSkills: [
        "aws",
        "docker",
        "kubernetes",
        "terraform",
        "jenkins",
        "ci/cd",
        "linux",
        "python",
        "git",
      ],
      minAtsScore: 75,
      applyLink:
        "https://jobs.netflix.com/search?q=DevOps%20Engineer",
      description:
        "Maintain and improve deployment infrastructure for streaming services.",
    },
    {
      id: "data-scientist-spark",
      title: "Data Scientist",
      company: "Apache Spark",
      location: "San Francisco",
      requiredSkills: [
        "python",
        "pandas",
        "numpy",
        "machine learning",
        "deep learning",
        "sql",
        "spark",
      ],
      minAtsScore: 80,
      applyLink:
        "https://www.linkedin.com/jobs/search/?keywords=Data%20Scientist%20Spark",
      description:
        "Analyze large datasets and build predictive models using Apache Spark.",
    },
  ];

  const userSkillsLower = userSkills.map((skill) =>
    skill.toLowerCase()
  );

  const matchedJobs = jobOpportunities.filter((job) => {
    if (atsScore < job.minAtsScore) return false;

    const matchingSkills = job.requiredSkills.filter(
      (skill) =>
        userSkillsLower.includes(skill.toLowerCase())
    );

    const skillMatchPercentage =
      (matchingSkills.length / job.requiredSkills.length) *
      100;

    return skillMatchPercentage >= 50;
  });

  const missingSkills = matchedJobs.flatMap((job) =>
    job.requiredSkills.filter(
      (skill) =>
        !userSkillsLower.includes(skill.toLowerCase())
    )
  );

  return {
    matchedJobs: matchedJobs.map((job) => ({
      ...job,
      skillMatchPercentage: Math.round(
        (job.requiredSkills.filter((skill) =>
          userSkillsLower.includes(skill.toLowerCase())
        ).length /
          job.requiredSkills.length) *
          100
      ),
    })),

    missingSkills: [
      ...new Set(
        missingSkills.map((skill) => skill.toLowerCase())
      ),
    ],

    skillRoadmap: null,
  };
}

// ==========================================
// GET JOB MATCHES
// ==========================================

export const getJobMatches = async (req, res) => {
  try {
    const latestResume = await Resume.findOne({
      user: req.user.id,
    }).sort({ createdAt: -1 });

    if (!latestResume) {
      return res.status(404).json({
        message: "No resume found. Please upload a resume first.",
      });
    }

    const skills = latestResume.extractedSkills;
    const atsScore = latestResume.readinessScore;

    const jobAnalysis = generateJobMatches(
      skills,
      atsScore
    );

    return res.json({
      message: "Job matches generated successfully",
      jobs: jobAnalysis.matchedJobs,
      totalJobs: jobAnalysis.matchedJobs.length,
      missingSkills: jobAnalysis.missingSkills,
      skillRoadmap: jobAnalysis.skillRoadmap,
      currentSkills: skills,
      atsScore,
    });
  } catch (error) {
    console.error(error);

    return res.status(500).json({
      message: "Failed to generate job matches",
    });
  }
};

// ==========================================
// TUTOR CHAT
// ==========================================

export const tutorChat = async (req, res) => {
  try {
    console.log("🤖 tutorChat function called");

    const { message } = req.body || {};

    console.log("📋 Request body:", {
      message,
    });

    console.log("👤 User ID:", req.user?.id);

    const question =
      typeof message === "string"
        ? message.trim()
        : "";

    if (!question) {
      return res.status(400).json({
        message: "Message is required",
      });
    }

    const latestResume = await Resume.findOne({
      user: req.user.id,
    }).sort({ createdAt: -1 });

    if (!latestResume) {
      return res.status(404).json({
        message: "No resume found. Please upload a resume first.",
      });
    }

    const skills = Array.isArray(
      latestResume.extractedSkills
    )
      ? latestResume.extractedSkills
      : [];

    const atsScore = latestResume.readinessScore || 0;

    const roadmap = generatePersonalizedRoadmap(
      skills,
      atsScore
    );

    const jobAnalysis = generateJobMatches(
      skills,
      atsScore
    );

    const q = question.toLowerCase();

    const completed = roadmap.filter(
      (step) => step.status === "completed"
    );

    const current = roadmap.filter(
      (step) => step.status === "current"
    );

    const locked = roadmap.filter(
      (step) => step.status === "locked"
    );

    const jobs = Array.isArray(
      jobAnalysis?.matchedJobs
    )
      ? jobAnalysis.matchedJobs
      : [];

    const missingSkills = Array.isArray(
      jobAnalysis?.missingSkills
    )
      ? jobAnalysis.missingSkills
      : [];

    let answer = "";

    if (
      q.includes("roadmap") ||
      q.includes("next") ||
      q.includes("learn")
    ) {
      const next = current.slice(0, 2);

      answer = [
        `Roadmap status: ${completed.length} completed, ${current.length} in progress, ${locked.length} locked.`,

        next.length
          ? `Next focus:\n${next
              .map(
                (step, index) =>
                  `${index + 1}. ${step.title} (${step.estimatedTime})`
              )
              .join("\n")}`
          : "Next focus: Keep going—your roadmap is already optimized.",
      ].join("\n\n");
    } else if (
      q.includes("job") ||
      q.includes("apply")
    ) {
      const topJobs = jobs
        .slice()
        .sort(
          (a, b) =>
            (b.skillMatchPercentage || 0) -
            (a.skillMatchPercentage || 0)
        )
        .slice(0, 3);

      answer = [
        `Based on your resume (ATS ${atsScore}%) I found ${jobs.length} matching roles.`,

        topJobs.length
          ? topJobs
              .map(
                (job, index) =>
                  `${index + 1}. ${job.title} at ${job.company} (${job.skillMatchPercentage}% match)\n   Apply: ${job.applyLink}`
              )
              .join("\n")
          : "No strong matches yet—add more projects/skills and re-upload.",

        missingSkills.length
          ? `Skill gaps to focus: ${missingSkills
              .slice(0, 8)
              .join(", ")}.`
          : "Your coverage is strong—tailor your resume to each job description.",
      ].join("\n\n");
    } else {
      answer = [
        `Your ATS score is ${atsScore}%.`,

        `Detected skills: ${
          skills.slice(0, 12).join(", ") ||
          "(none detected)"
        }`,

        "Ask: 'What should I learn next?' or 'Which jobs should I apply for first?'",
      ].join("\n\n");
    }

    return res.json({
      answer,
    });
  } catch (error) {
    console.error(error);

    return res.status(500).json({
      message: "Tutor chat failed",
    });
  }
};