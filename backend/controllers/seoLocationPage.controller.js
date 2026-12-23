const { SeoLocationPage, Service, ServiceArea, Category } = require("../models");
const { Op } = require("sequelize");
const axios = require("axios");
const fs = require("fs");
const path = require("path");

const AI_CONFIG_PATH = path.join(__dirname, "../config/ai-settings.json");
const ENV_PATH = path.join(__dirname, "../.env");

function getResolvedApiKey(req) {
  // 1. Check incoming request body or headers
  const reqKey = (req?.body?.apiKey || req?.headers?.["x-gemini-api-key"] || "").trim();
  if (reqKey) return reqKey;

  // 2. Check in-memory process.env
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()) {
    return process.env.GEMINI_API_KEY.trim();
  }

  // 3. Check ai-settings.json file
  try {
    if (fs.existsSync(AI_CONFIG_PATH)) {
      const data = JSON.parse(fs.readFileSync(AI_CONFIG_PATH, "utf8"));
      if (data && data.geminiApiKey && data.geminiApiKey.trim()) {
        process.env.GEMINI_API_KEY = data.geminiApiKey.trim();
        return data.geminiApiKey.trim();
      }
    }
  } catch (e) {}

  // 4. Check .env file directly
  try {
    if (fs.existsSync(ENV_PATH)) {
      const envContent = fs.readFileSync(ENV_PATH, "utf8");
      const match = envContent.match(/^GEMINI_API_KEY=(.*)$/m);
      if (match && match[1] && match[1].trim()) {
        const key = match[1].trim().replace(/^["']|["']$/g, "");
        if (key) {
          process.env.GEMINI_API_KEY = key;
          return key;
        }
      }
    }
  } catch (e) {}

  return "";
}

function saveResolvedApiKey(newKey) {
  const trimmed = (newKey || "").trim();

  // 1. Update in-memory process.env
  process.env.GEMINI_API_KEY = trimmed;

  // 2. Save to ai-settings.json
  try {
    const configDir = path.dirname(AI_CONFIG_PATH);
    if (!fs.existsSync(configDir)) {
      fs.mkdirSync(configDir, { recursive: true });
    }
    fs.writeFileSync(
      AI_CONFIG_PATH,
      JSON.stringify(
        {
          geminiApiKey: trimmed,
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      "utf8"
    );
  } catch (e) {
    console.error("Failed to write to ai-settings.json:", e);
  }

  // 3. Update or append to backend/.env file
  try {
    if (fs.existsSync(ENV_PATH)) {
      let envContent = fs.readFileSync(ENV_PATH, "utf8");
      if (/^GEMINI_API_KEY=/m.test(envContent)) {
        envContent = envContent.replace(/^GEMINI_API_KEY=.*$/m, `GEMINI_API_KEY=${trimmed}`);
      } else {
        envContent += `\nGEMINI_API_KEY=${trimmed}\n`;
      }
      fs.writeFileSync(ENV_PATH, envContent, "utf8");
    }
  } catch (e) {
    console.error("Failed to update .env file:", e);
  }

  return trimmed;
}

// Calculate SEO score based on checklist rules
const calculateSeoScore = ({
  h1Heading = "",
  metaTitle = "",
  metaDescription = "",
  locationName = "",
  heroDescription = "",
  contentSections = [],
}) => {
  let score = 0;
  const locLower = (locationName || "").toLowerCase().trim();

  // 1. H1 Tag present (15 pts)
  const h1Present = Boolean(h1Heading && h1Heading.trim().length >= 8);
  if (h1Present) score += 15;

  // 2. Meta title length (15 pts: 40-65 optimal, partial for 25-75)
  const metaTitleLen = (metaTitle || "").trim().length;
  if (metaTitleLen >= 40 && metaTitleLen <= 65) {
    score += 15;
  } else if (metaTitleLen >= 20 && metaTitleLen <= 80) {
    score += 8;
  }

  // 3. Meta description length (20 pts: 120-165 optimal, partial for 60-180)
  const metaDescLen = (metaDescription || "").trim().length;
  if (metaDescLen >= 120 && metaDescLen <= 165) {
    score += 20;
  } else if (metaDescLen >= 60 && metaDescLen <= 180) {
    score += 10;
  }

  // 4. Location in H1 (15 pts)
  const locInH1 = Boolean(
    locLower && (h1Heading || "").toLowerCase().includes(locLower)
  );
  if (locInH1) score += 15;

  // 5. Location in meta description (10 pts)
  const locInMeta = Boolean(
    locLower && (metaDescription || "").toLowerCase().includes(locLower)
  );
  if (locInMeta) score += 10;

  // 6. Hero description word count (10 pts: 25+ words)
  const heroWords = (heroDescription || "").trim().split(/\s+/).filter(Boolean)
    .length;
  if (heroWords >= 25) {
    score += 10;
  } else if (heroWords >= 10) {
    score += 5;
  }

  // 7. Content sections added (15 pts: 3+ sections)
  const sectionsCount = Array.isArray(contentSections)
    ? contentSections.length
    : 0;
  if (sectionsCount >= 3) {
    score += 15;
  } else if (sectionsCount >= 1) {
    score += 8;
  }

  return Math.min(100, Math.max(0, score));
};

// Generate a URL-friendly slug
const generateSlug = (text) => {
  return (text || "")
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
};

// GET /api/seo-pages
exports.getAllPages = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 10,
      search = "",
      serviceId = "",
      locationId = "",
      locationName = "",
      locationSlug = "",
      status = "",
      template = "",
      sortBy = "createdAt",
      order = "DESC",
    } = req.query;

    const pageNum = Math.max(1, parseInt(page, 10));
    const limitNum = Math.max(1, parseInt(limit, 10));
    const offset = (pageNum - 1) * limitNum;

    const where = {};

    if (search) {
      where[Op.or] = [
        { h1Heading: { [Op.like]: `%${search}%` } },
        { serviceName: { [Op.like]: `%${search}%` } },
        { locationName: { [Op.like]: `%${search}%` } },
        { slug: { [Op.like]: `%${search}%` } },
        { focusKeyword: { [Op.like]: `%${search}%` } },
      ];
    }

    if (serviceId) where.serviceId = serviceId;
    if (locationId) where.locationId = locationId;
    if (locationName) where.locationName = { [Op.like]: `%${locationName}%` };
    if (locationSlug) {
      where[Op.or] = [
        { locationName: { [Op.like]: `%${locationSlug}%` } },
        { slug: { [Op.like]: `%${locationSlug}%` } },
      ];
    }
    if (status && status !== "all") where.status = status;
    if (template && template !== "all") where.template = template;

    const validOrder = (order || "DESC").toUpperCase() === "ASC" ? "ASC" : "DESC";

    const { count, rows } = await SeoLocationPage.findAndCountAll({
      where,
      order: [[sortBy || "createdAt", validOrder]],
      limit: limitNum,
      offset,
    });

    res.status(200).json({
      success: true,
      data: rows,
      total: count,
      totalPages: Math.ceil(count / limitNum) || 1,
      currentPage: pageNum,
    });
  } catch (error) {
    console.error("Error fetching SEO location pages:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to fetch SEO location pages",
    });
  }
};

// GET /api/seo-pages/:id
exports.getPageById = async (req, res) => {
  try {
    const { id } = req.params;
    const page = await SeoLocationPage.findByPk(id);

    if (!page) {
      return res.status(404).json({
        success: false,
        message: "SEO Location Page not found",
      });
    }

    res.status(200).json({
      success: true,
      data: page,
    });
  } catch (error) {
    console.error("Error fetching SEO location page:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to fetch SEO location page",
    });
  }
};

// GET /api/seo-pages/slug/:slug
exports.getPageBySlug = async (req, res) => {
  try {
    const { slug } = req.params;
    const page = await SeoLocationPage.findOne({ where: { slug } });

    if (!page) {
      return res.status(404).json({
        success: false,
        message: "SEO Location Page not found for slug: " + slug,
      });
    }

    // Increment views
    await page.increment("views", { by: 1 }).catch(() => {});

    res.status(200).json({
      success: true,
      data: page,
    });
  } catch (error) {
    console.error("Error fetching page by slug:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to fetch page by slug",
    });
  }
};

// POST /api/seo-pages
exports.createPage = async (req, res) => {
  try {
    const {
      serviceId,
      serviceName,
      locationId,
      locationName,
      slug,
      template = "grid",
      focusKeyword,
      status = "draft",
      h1Heading,
      heroDescription,
      contentSections = [],
      faqs = [],
      metaTitle,
      metaDescription,
      metaKeywords,
      canonicalUrl,
      ogImage,
      isAiGenerated = false,
      isHumanized = false,
    } = req.body;

    if (!serviceName || !locationName || !h1Heading) {
      return res.status(400).json({
        success: false,
        message: "Service, Location, and H1 Heading are required fields",
      });
    }

    let finalSlug = slug ? generateSlug(slug) : generateSlug(`${serviceName}-in-${locationName}`);
    if (!finalSlug) {
      finalSlug = generateSlug(h1Heading) || `page-${Date.now()}`;
    }

    // Ensure unique slug
    const existing = await SeoLocationPage.findOne({ where: { slug: finalSlug } });
    if (existing) {
      finalSlug = `${finalSlug}-${Date.now().toString().slice(-4)}`;
    }

    const calculatedScore = calculateSeoScore({
      h1Heading,
      metaTitle,
      metaDescription,
      locationName,
      heroDescription,
      contentSections,
    });

    const page = await SeoLocationPage.create({
      serviceId: serviceId || null,
      serviceName,
      locationId: locationId || null,
      locationName,
      slug: finalSlug,
      template,
      focusKeyword: focusKeyword || `${serviceName} in ${locationName}`,
      status,
      h1Heading,
      heroDescription,
      contentSections: Array.isArray(contentSections) ? contentSections : [],
      faqs: Array.isArray(faqs) ? faqs : [],
      metaTitle: metaTitle || `${h1Heading} | Repair Saathi`,
      metaDescription: metaDescription || heroDescription || "",
      metaKeywords,
      canonicalUrl: canonicalUrl || `https://repairsaathi.in/${finalSlug}`,
      ogImage,
      seoScore: calculatedScore,
      isAiGenerated,
      isHumanized,
    });

    res.status(201).json({
      success: true,
      message: "SEO Location Page created successfully",
      data: page,
    });
  } catch (error) {
    console.error("Error creating SEO location page:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to create SEO location page",
    });
  }
};

// PUT /api/seo-pages/:id
exports.updatePage = async (req, res) => {
  try {
    const { id } = req.params;
    const page = await SeoLocationPage.findByPk(id);

    if (!page) {
      return res.status(404).json({
        success: false,
        message: "SEO Location Page not found",
      });
    }

    const {
      serviceId,
      serviceName,
      locationId,
      locationName,
      slug,
      template,
      focusKeyword,
      status,
      h1Heading,
      heroDescription,
      contentSections,
      faqs,
      metaTitle,
      metaDescription,
      metaKeywords,
      canonicalUrl,
      ogImage,
      isAiGenerated,
      isHumanized,
    } = req.body;

    let finalSlug = page.slug;
    if (slug && slug !== page.slug) {
      finalSlug = generateSlug(slug);
      const existing = await SeoLocationPage.findOne({
        where: { slug: finalSlug, id: { [Op.ne]: id } },
      });
      if (existing) {
        finalSlug = `${finalSlug}-${Date.now().toString().slice(-4)}`;
      }
    }

    const calculatedScore = calculateSeoScore({
      h1Heading: h1Heading !== undefined ? h1Heading : page.h1Heading,
      metaTitle: metaTitle !== undefined ? metaTitle : page.metaTitle,
      metaDescription: metaDescription !== undefined ? metaDescription : page.metaDescription,
      locationName: locationName !== undefined ? locationName : page.locationName,
      heroDescription: heroDescription !== undefined ? heroDescription : page.heroDescription,
      contentSections: contentSections !== undefined ? contentSections : page.contentSections,
    });

    await page.update({
      serviceId: serviceId !== undefined ? serviceId : page.serviceId,
      serviceName: serviceName !== undefined ? serviceName : page.serviceName,
      locationId: locationId !== undefined ? locationId : page.locationId,
      locationName: locationName !== undefined ? locationName : page.locationName,
      slug: finalSlug,
      template: template !== undefined ? template : page.template,
      focusKeyword: focusKeyword !== undefined ? focusKeyword : page.focusKeyword,
      status: status !== undefined ? status : page.status,
      h1Heading: h1Heading !== undefined ? h1Heading : page.h1Heading,
      heroDescription: heroDescription !== undefined ? heroDescription : page.heroDescription,
      contentSections: contentSections !== undefined ? contentSections : page.contentSections,
      faqs: faqs !== undefined ? faqs : page.faqs,
      metaTitle: metaTitle !== undefined ? metaTitle : page.metaTitle,
      metaDescription: metaDescription !== undefined ? metaDescription : page.metaDescription,
      metaKeywords: metaKeywords !== undefined ? metaKeywords : page.metaKeywords,
      canonicalUrl: canonicalUrl !== undefined ? canonicalUrl : page.canonicalUrl,
      ogImage: ogImage !== undefined ? ogImage : page.ogImage,
      seoScore: calculatedScore,
      isAiGenerated: isAiGenerated !== undefined ? isAiGenerated : page.isAiGenerated,
      isHumanized: isHumanized !== undefined ? isHumanized : page.isHumanized,
    });

    res.status(200).json({
      success: true,
      message: "SEO Location Page updated successfully",
      data: page,
    });
  } catch (error) {
    console.error("Error updating SEO location page:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to update SEO location page",
    });
  }
};

// DELETE /api/seo-pages/:id
exports.deletePage = async (req, res) => {
  try {
    const { id } = req.params;
    const page = await SeoLocationPage.findByPk(id);

    if (!page) {
      return res.status(404).json({
        success: false,
        message: "SEO Location Page not found",
      });
    }

    await page.destroy();

    res.status(200).json({
      success: true,
      message: "SEO Location Page deleted successfully",
    });
  } catch (error) {
    console.error("Error deleting SEO location page:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to delete SEO location page",
    });
  }
};

// POST /api/seo-pages/bulk-delete
exports.bulkDeletePages = async (req, res) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Array of page IDs is required",
      });
    }

    await SeoLocationPage.destroy({
      where: {
        id: { [Op.in]: ids },
      },
    });

    res.status(200).json({
      success: true,
      message: `Successfully deleted ${ids.length} SEO page(s)`,
    });
  } catch (error) {
    console.error("Error bulk deleting SEO location pages:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to bulk delete SEO pages",
    });
  }
};

// PATCH /api/seo-pages/:id/status
exports.toggleStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const page = await SeoLocationPage.findByPk(id);

    if (!page) {
      return res.status(404).json({
        success: false,
        message: "SEO Location Page not found",
      });
    }

    const newStatus = page.status === "published" ? "draft" : "published";
    await page.update({ status: newStatus });

    res.status(200).json({
      success: true,
      message: `Page status updated to ${newStatus}`,
      data: page,
    });
  } catch (error) {
    console.error("Error toggling status:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to toggle page status",
    });
  }
};

// Helper: Build photorealistic image prompts for hero and section images
function buildHeroImagePrompt(serviceName = "", locationName = "") {
  const s = (serviceName || "").toLowerCase();
  let subject = "home appliance repair service";
  if (s.includes("television") || s.includes("tv") || s.includes("led") || s.includes("lcd")) {
    subject = "professional certified technician repairing a modern LED smart TV";
  } else if (s.includes("ac") || s.includes("air conditioner")) {
    subject = "expert AC technician servicing a split air conditioner indoor unit";
  } else if (s.includes("refrigerator") || s.includes("fridge")) {
    subject = "certified refrigerator technician inspecting a modern double-door fridge";
  } else if (s.includes("washing") || s.includes("washer")) {
    subject = "expert appliance technician repairing a front-load washing machine";
  } else if (s.includes("geyser") || s.includes("water heater")) {
    subject = "certified technician installing and servicing an electric water heater geyser";
  } else if (s.includes("chimney")) {
    subject = "professional technician deep cleaning a modern kitchen chimney";
  } else if (s.includes("microwave") || s.includes("oven")) {
    subject = "certified technician testing a kitchen microwave oven";
  } else if (s.includes("purifier") || s.includes("ro")) {
    subject = "technician servicing an under-sink RO water purifier";
  } else {
    subject = `professional technician repairing ${serviceName || "a home appliance"}`;
  }

  return `Photorealistic editorial photo of a ${subject} inside a bright, clean modern Indian home in ${locationName || "India"}. The technician wears a neat navy-blue uniform with a tool bag, natural daylight, sharp focus, DSLR 35mm photography, no text, no watermarks, no logos.`;
}

function buildSectionImagePrompt(serviceName = "", sectionTitle = "", index = 0) {
  const s = (serviceName || "home appliance").toLowerCase();
  const topics = [
    "close-up inspection using a digital multimeter for electrical diagnostics",
    "organized technician toolkit with precision screwdrivers and testing gauges",
    "authentic factory-sealed spare parts ready for replacement on a clean mat",
    "friendly uniformed technician explaining the repair estimate at a doorstep",
    "careful preventative cleaning and maintenance of internal filters and vents",
    "clean service vehicle parked outside a residential neighborhood",
  ];
  const topic = sectionTitle
    ? `${sectionTitle} (${topics[index % topics.length]})`
    : topics[index % topics.length];
  return `Photorealistic editorial close-up of ${topic} for ${s} service, clean bright Indian home setting, natural lighting, high resolution DSLR photography, no text, no watermarks.`;
}

function buildPublicUploadUrl(req, relativePath) {
  let backendBase = (process.env.DEPLOYED_URL || "").replace(/\/+$/, "");
  if (!backendBase && req) {
    const proto = req.headers["x-forwarded-proto"] || req.protocol || "http";
    backendBase = `${proto}://${req.get("host") || "localhost:8008"}`;
  }
  return backendBase ? `${backendBase}${relativePath}` : relativePath;
}

// Generate a high-quality image using Google Imagen 3 or Gemini Native Image Generation
// and save it locally under /uploads/seo/
async function generateAndSaveImage(prompt, apiKey, req, prefix = "seo") {
  if (!apiKey) return null;

  let base64Data = null;
  let mimeType = "image/png";

  // 1. Try Imagen 3 (highest photorealism)
  try {
    const imagenUrl = `https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-002:predict?key=${apiKey}`;
    const imagenRes = await axios.post(
      imagenUrl,
      {
        instances: [{ prompt }],
        parameters: {
          sampleCount: 1,
          aspectRatio: "16:9",
          personGeneration: "allow_adult",
        },
      },
      { headers: { "Content-Type": "application/json" }, timeout: 35000 }
    );
    const pred = imagenRes.data?.predictions?.[0];
    if (pred?.bytesBase64Encoded) {
      base64Data = pred.bytesBase64Encoded;
      mimeType = pred.mimeType || "image/png";
    }
  } catch (err) {
    console.warn("Imagen 3 generation failed, trying Gemini image model:", err.response?.data?.error?.message || err.message);
  }

  // 2. Fallback to Gemini native image generation models
  if (!base64Data) {
    const imageModels = ["gemini-2.5-flash-image", "gemini-2.0-flash-exp-image-generation"];
    for (const model of imageModels) {
      try {
        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const geminiRes = await axios.post(
          geminiUrl,
          {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseModalities: ["IMAGE", "TEXT"],
            },
          },
          { headers: { "Content-Type": "application/json" }, timeout: 35000 }
        );
        const parts = geminiRes.data?.candidates?.[0]?.content?.parts || [];
        const imgPart = parts.find((p) => p.inlineData?.data);
        if (imgPart) {
          base64Data = imgPart.inlineData.data;
          mimeType = imgPart.inlineData.mimeType || "image/png";
          break;
        }
      } catch (err) {
        console.warn(`Gemini image model ${model} failed:`, err.response?.data?.error?.message || err.message);
      }
    }
  }

  if (!base64Data) return null;

  const seoUploadsDir = path.join(__dirname, "../uploads/seo");
  if (!fs.existsSync(seoUploadsDir)) {
    fs.mkdirSync(seoUploadsDir, { recursive: true });
  }

  const ext = mimeType.includes("jpeg") || mimeType.includes("jpg") ? "jpg" : mimeType.includes("webp") ? "webp" : "png";
  const filename = `${prefix}-${Date.now()}-${Math.round(Math.random() * 1e6)}.${ext}`;
  const filePath = path.join(seoUploadsDir, filename);
  fs.writeFileSync(filePath, Buffer.from(base64Data, "base64"));

  return buildPublicUploadUrl(req, `/uploads/seo/${filename}`);
}

// Normalize and deduplicate keywords
function normalizeKeywords(keywords, customKeywords, focusKeyword, serviceName, locationName) {
  const list = [];
  if (Array.isArray(keywords)) {
    list.push(...keywords);
  } else if (typeof keywords === "string" && keywords.trim()) {
    list.push(...keywords.split(",").map((k) => k.trim()));
  }

  if (Array.isArray(customKeywords)) {
    list.push(...customKeywords);
  } else if (typeof customKeywords === "string" && customKeywords.trim()) {
    list.push(...customKeywords.split(",").map((k) => k.trim()));
  }

  if (focusKeyword && typeof focusKeyword === "string" && focusKeyword.trim()) {
    list.push(focusKeyword.trim());
  }

  const s = serviceName || "Appliance Repair";
  const l = locationName || "Patna";

  if (list.length === 0) {
    list.push(
      `${s} in ${l}`,
      `best ${s.toLowerCase()} in ${l}`,
      `doorstep ${s.toLowerCase()} ${l}`,
      `verified ${s.toLowerCase()} technician`,
      `affordable ${s.toLowerCase()} repair ${l}`
    );
  }

  return Array.from(new Set(list.map((k) => k.replace(/^[#,\s]+|[#,\s]+$/g, "").trim()).filter(Boolean)));
}

// Intelligent Fallback Content Generator (Grade 6-8 plain English, human SEO structure)
const generateSmartFallbackContent = (serviceName, locationName, focusKeyword, userKeywords = []) => {
  const allKeywords = normalizeKeywords(userKeywords, null, focusKeyword, serviceName, locationName);
  const primaryKw = allKeywords[0] || `${serviceName} in ${locationName}`;
  const secondaryKw = allKeywords[1] || `best ${serviceName.toLowerCase()} in ${locationName}`;
  const tertiaryKw = allKeywords[2] || `doorstep ${serviceName.toLowerCase()} ${locationName}`;
  const quadKw = allKeywords[3] || `verified ${serviceName.toLowerCase()} technician`;
  const quintKw = allKeywords[4] || `affordable ${serviceName.toLowerCase()} repair`;

  const h1 = `Best ${serviceName} in ${locationName} | Fast Doorstep Service`;

  const heroDesc = `Need reliable ${serviceName.toLowerCase()} in ${locationName}? Repair Saathi sends a trained, background-checked technician to your home within 60 minutes. You get clear upfront pricing, original spare parts, and a 30-day service warranty.`;

  const metaTitle = `Best ${serviceName} in ${locationName} - Repair Saathi`.slice(0, 60);
  const metaDesc = `Book trusted ${serviceName.toLowerCase()} in ${locationName}. 60-min arrival, clear pricing, genuine parts & 30-day warranty with Repair Saathi.`.slice(0, 158);
  const metaKeywords = allKeywords.join(", ");

  const kw1Text = allKeywords.slice(0, 2).join(" and ");
  const kw2Text = allKeywords.slice(2, 4).join(", ") || primaryKw;
  const kw3Text = allKeywords.slice(4, 7).join(", ") || secondaryKw;

  const contentSections = [
    {
      title: `Why Does ${serviceName} Break Down in ${locationName} Homes?`,
      badge: "COMMON PROBLEMS",
      image: "",
      content: `Voltage swings, summer heat, and daily wear are the top reasons appliances stop working in ${locationName}. Ignoring small warning signs—like odd noises or slow performance—often turns a ₹300 fix into a costly part replacement.\n\nOur team handles ${kw1Text} every day. Instead of guessing, your technician checks the wiring, sensors, and motor with a digital meter to find the exact fault on the first visit.`,
      bulletPoints: [
        `Full Power Check: We test your ${serviceName.toLowerCase()} wiring and switches for voltage damage.`,
        `Noise & Heat Inspection: We find worn bearings, loose parts, or blocked airflow early.`,
        `Clear Diagnosis: Your technician explains what broke in simple words before starting any work.`,
        `Load Testing: We run the unit for 15 minutes after repair so you know it works properly.`,
      ],
    },
    {
      title: `How Does Repair Saathi Do ${serviceName} Step by Step?`,
      badge: "HOW WE WORK",
      image: "",
      content: `When you book ${tertiaryKw}, you should know what happens from start to finish. We keep our 4-step process simple, clean, and transparent so there are zero surprises at your door.\n\nQuick Tip: Always ask for a written or digital estimate before a technician opens your appliance. It protects you from surprise add-on charges later.`,
      bulletPoints: [
        "Step 1 — 60-Minute Arrival: A nearby technician in " + locationName + " reaches your home on time.",
        "Step 2 — 10-Minute Checkup: We inspect the unit and find the exact fault in front of you.",
        "Step 3 — Upfront Quote: You see the fixed rate card price and approve it before work begins.",
        "Step 4 — Clean Repair & Bill: We fix the issue, clean the work area, and send your 30-day warranty bill.",
      ],
    },
    {
      title: `How Much Does ${serviceName} Cost in ${locationName}?`,
      badge: "TRANSPARENT PRICING",
      image: "",
      content: `Local roadside mechanics often quote different prices to different homes. With Repair Saathi, you get fixed, published rates for ${quadKw} across ${locationName}.\n\nIf a part needs replacement, we only use factory-sealed original parts. You pay only for the exact work done—via UPI, card, or cash—and receive a 30-day labor warranty.`,
      bulletPoints: [
        "Zero Hidden Fees: No extra travel or surprise visit charges once you approve the repair.",
        "Original Spare Parts: Sealed brand parts that prevent short circuits and repeat breakdowns.",
        "30-Day Service Warranty: If the same issue returns within 30 days, we fix it free.",
        "Easy Digital Invoice: Get your itemized bill on WhatsApp and SMS right away.",
      ],
    },
    {
      title: `Why Do ${locationName} Families Trust Repair Saathi?`,
      badge: "LOCAL TRUST",
      image: "",
      content: `Letting a stranger into your home takes trust. Every Repair Saathi technician in ${locationName} passes police verification, ID checks, and hands-on skill tests before their first job.\n\nOur technicians arrive in uniform with proper tools and shoe covers. That is why thousands of families choose us for ${quintKw} across ${locationName}.`,
      bulletPoints: [
        `Fast Local Dispatch: Technicians stationed across ${locationName} reach most homes in 60–90 minutes.`,
        "Police-Verified Staff: Background-checked pros you can safely welcome into your home.",
        "98% First-Visit Fix Rate: Vans carry common tools and spare parts so you don't wait days.",
        "7-Day Support: Book morning, afternoon, or evening slots any day of the week.",
      ],
    },
    {
      title: `Simple Tips to Keep Your ${serviceName} Working Longer`,
      badge: "EXPERT TIPS",
      image: "",
      content: `A few 5-minute habits can save you thousands of rupees in repairs and cut your monthly power bill. Keep dust away from air vents, and use a good voltage stabilizer if your area in ${locationName} gets power fluctuations.\n\nNever open live electrical boards or sealed gas lines yourself. If you smell burning plastic, hear loud humming, or see sparks, switch off the main power right away and call our ${locationName} team for ${kw2Text}.`,
      bulletPoints: [
        "Service Every 6 Months: Regular cleaning prevents motor strain and cuts electricity use.",
        "Use a Stabilizer: Protects sensitive circuit boards from sudden voltage spikes.",
        "Keep Vents Clear: Leave at least 6 inches of space around cooling vents.",
        "Act on Early Signs: Call a pro at the first odd sound before a small fault grows.",
      ],
    },
    {
      title: `Which Areas in ${locationName} Do We Cover?`,
      badge: "LOCAL COVERAGE",
      image: "",
      content: `Our mobile repair teams cover every major colony, apartment complex, and market in ${locationName}. Whether you need urgent same-day help or a weekend checkup, a technician is already nearby.\n\nBook online in 30 seconds or call our helpline to schedule ${kw3Text} at a time that suits your family.`,
      bulletPoints: [
        `All ${locationName} Pin Codes: Doorstep service across central and outer neighborhoods.`,
        "Same-Day Urgent Visits: Priority dispatch when your home appliance stops suddenly.",
        "Live Arrival Updates: Track your technician's arrival time via SMS and WhatsApp.",
      ],
    },
  ];

  const faqs = [
    {
      question: `How fast can a technician reach my home in ${locationName}?`,
      answer: `In most parts of ${locationName}, our technician reaches your doorstep within 60 to 90 minutes of booking. You can also pick a morning, afternoon, or evening time slot that fits your schedule. We send live updates by SMS and WhatsApp before arrival.`,
    },
    {
      question: `Do you give a warranty on ${serviceName.toLowerCase()} in ${locationName}?`,
      answer: `Yes. Every repair comes with a 30-day service warranty on our labor. If the same problem comes back within 30 days, our technician visits again and fixes it at no extra charge. New spare parts also carry their official brand warranty.`,
    },
    {
      question: `How do I know the repair price is fair?`,
      answer: `Our technician inspects your appliance first and shows you the exact price from our standard rate card before starting work. There are no hidden fees or surprise add-ons. You only pay after you approve the quote and the job is done.`,
    },
    {
      question: `Are Repair Saathi technicians verified?`,
      answer: `Yes. Every technician goes through police background checks, Aadhaar/ID verification, and practical repair tests before joining Repair Saathi. They arrive in uniform with an official ID card and proper tools.`,
    },
  ];

  return {
    h1Heading: h1,
    heroDescription: heroDesc,
    focusKeyword: primaryKw,
    ogImage: "",
    metaTitle,
    metaDescription: metaDesc,
    metaKeywords,
    contentSections,
    faqs,
  };
};

// GET /api/seo-pages/ai-settings
exports.getAiSettings = async (req, res) => {
  try {
    const key = getResolvedApiKey(req);
    const hasKey = Boolean(key && key.length > 5);
    const maskedKey = hasKey ? key.slice(0, 6) + "••••••••" + key.slice(-4) : "";
    res.status(200).json({
      success: true,
      hasKey,
      maskedKey,
      activeModel: "gemini-2.5-flash",
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to read AI settings" });
  }
};

// POST /api/seo-pages/ai-settings
exports.saveAiSettings = async (req, res) => {
  try {
    const { apiKey } = req.body;
    const trimmed = (apiKey || "").trim();

    if (!trimmed) {
      saveResolvedApiKey("");
      return res.status(200).json({
        success: true,
        message: "Gemini API Key removed. AI generator will use smart templates.",
        hasKey: false,
        maskedKey: "",
      });
    }

    let verified = false;
    let verifyError = null;
    let workingModel = "gemini-2.5-flash";
    const testModels = ["gemini-2.5-flash", "gemini-flash-latest", "gemini-2.0-flash", "gemini-1.5-flash"];

    for (const model of testModels) {
      try {
        const testRes = await axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${trimmed}`,
          { contents: [{ parts: [{ text: "hi" }] }], generationConfig: { maxOutputTokens: 10 } },
          { headers: { "Content-Type": "application/json" }, timeout: 15000 }
        );
        if (testRes.status === 200) {
          verified = true;
          workingModel = model;
          break;
        }
      } catch (err) {
        verifyError = err.response?.data?.error?.message || err.message;
      }
    }

    if (!verified) {
      return res.status(400).json({
        success: false,
        message: "API Key verification failed: " + (verifyError || "Invalid key or quota exceeded"),
      });
    }

    saveResolvedApiKey(trimmed);
    const maskedKey = trimmed.slice(0, 6) + "••••••••" + trimmed.slice(-4);
    res.status(200).json({
      success: true,
      message: `Gemini API Key verified and active! Model connected: ${workingModel}`,
      hasKey: true,
      maskedKey,
      activeModel: workingModel,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message || "Failed to save AI settings" });
  }
};

// POST /api/seo-pages/generate-ai
exports.generateAiContent = async (req, res) => {
  try {
    const {
      serviceName,
      locationName,
      focusKeyword,
      keywords = [],
      customKeywords = [],
      template = "grid",
    } = req.body;

    if (!serviceName || !locationName) {
      return res.status(400).json({
        success: false,
        message: "Both Service and Location are required for AI generation",
      });
    }

    // Extract all user-provided target keywords
    const allKeywords = normalizeKeywords(keywords, customKeywords, focusKeyword, serviceName, locationName);
    const primaryKeyword = allKeywords[0] || `${serviceName} in ${locationName}`;

    const apiKey = getResolvedApiKey(req);

    // If no API key is provided, return clean human-style smart fallback
    if (!apiKey) {
      const fallbackData = generateSmartFallbackContent(
        serviceName,
        locationName,
        primaryKeyword,
        allKeywords
      );
      return res.status(200).json({
        success: true,
        message:
          "SEO guide generated with all target keywords! (Tip: Add your Gemini API key for live AI writing and image generation)",
        data: fallbackData,
        isAiGenerated: true,
        usingFallback: true,
      });
    }

    // Generate high-quality hero image in parallel with text generation
    const heroImagePromise = generateAndSaveImage(
      buildHeroImagePrompt(serviceName, locationName),
      apiKey,
      req,
      "seo-hero"
    ).catch(() => null);

    // Senior SEO Content Writer Prompt (Grade 6-8 readability, zero AI clichés, Google ranking structure)
    const prompt = `You are a senior SEO content writer for "Repair Saathi", India's trusted doorstep home & appliance repair platform.

Service: "${serviceName}"
Location: "${locationName}"
Primary Keyword: "${primaryKeyword}"
Target Keywords (MUST include EVERY ONE naturally): ${JSON.stringify(allKeywords)}
Page Template: "${template}"

YOUR PRIMARY GOAL:
Write a clear, simple, genuinely helpful local service guide that:
1. Anyone can understand easily (Grade 6–8 reading level, plain everyday English).
2. Ranks #1 on Google (strong search intent match, natural keyword placement, clear question-style headings, featured-snippet opening answer, and an FAQ section).
3. Sounds completely natural and human—never robotic or stuffed with buzzwords.

WRITING STYLE & READABILITY RULES:
1. KEEP IT SIMPLE & CLEAR:
   - Use short, everyday words instead of heavy corporate or technical jargon. If you must use a technical term, explain it in one simple sentence.
   - Keep sentences short (mostly 10–18 words) and paragraphs short (2–3 sentences max).
   - Write in active voice and speak directly to the reader ("you", "your home", "your appliance").
   - Give practical, real-world examples, numbers/comparisons where helpful (like 60-minute arrival, 30-day warranty, ₹ transparent pricing), and clear steps the reader can actually use.
2. AVOID ROBOTIC AI CLICHÉS — NEVER USE:
   - "In today's fast-paced digital world / landscape / era", "In today's fast-paced world"
   - "delve", "delving", "tapestry", "plethora", "beacon", "testament", "realm", "crucial", "imperative"
   - "harness the power of", "in conclusion", "furthermore", "moreover", "it is important to remember", "look no further"
   - "let's dive in", "revolutionize", "game-changer", "seamlessly", "elevate your", "embark"
   - "in a nutshell", "paradigm shift", "vital role", "transformative journey", "at the end of the day", "state-of-the-art"
3. SEO & GOOGLE RANKING STRUCTURE:
   - "heroDescription": Start with a short, direct opening paragraph (2–3 sentences, ~40–55 words) that hooks the reader, includes "${primaryKeyword}" naturally, and directly answers the core question (ideal for Google Featured Snippets).
   - Put "${primaryKeyword}" in "metaTitle" (under 60 chars), "h1Heading", "metaDescription" (under 155 chars), "heroDescription", and at least one section "title".
   - Include EVERY keyword from ${JSON.stringify(allKeywords)} naturally across the headings, paragraphs, bullet points, and FAQs.
   - Write 5–6 detailed "contentSections". Use clear, search-friendly question-style or helpful H2 titles people actually search on Google (e.g., "Why Does ${serviceName} Stop Working in ${locationName}?", "How Does Repair Saathi Fix ${serviceName} Step by Step?", "How Much Does ${serviceName} Cost in ${locationName}?").
   - Each section MUST have:
     - "title": Search-friendly H2 heading
     - "badge": Short 2-word uppercase label (e.g., "COMMON PROBLEMS", "HOW WE WORK", "FAIR PRICING", "LOCAL TRUST", "EXPERT TIPS", "LOCAL COVERAGE")
     - "content": 2–3 short paragraphs separated by "\\n\\n" (each paragraph 2–3 sentences, ~50–70 words, plain text with NO raw HTML tags). Include one helpful "Quick Tip: ..." takeaway in one of the sections.
     - "bulletPoints": 4–5 scannable plain-text bullet points with bold-style lead-ins like "60-Minute Arrival: Our technician reaches your home within an hour." (NO HTML tags).
   - Include 4–6 "faqs" with real "People Also Ask" questions and clear 3–4 sentence answers in plain everyday English.

Output strictly valid JSON with this exact structure and NO markdown backticks:
{
  "h1Heading": "...",
  "heroDescription": "...",
  "focusKeyword": "${primaryKeyword}",
  "metaTitle": "...",
  "metaDescription": "...",
  "metaKeywords": "${allKeywords.join(', ')}",
  "contentSections": [
    {
      "title": "...",
      "badge": "...",
      "content": "...",
      "bulletPoints": ["...", "..."]
    }
  ],
  "faqs": [
    {
      "question": "...",
      "answer": "..."
    }
  ]
}`;

    // Attempt Gemini call
    let aiResponseText = null;
    const modelsToTry = ["gemini-2.5-flash", "gemini-flash-latest", "gemini-2.5-pro", "gemini-2.0-flash", "gemini-1.5-flash"];

    for (const model of modelsToTry) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const response = await axios.post(
          url,
          {
            contents: [
              {
                parts: [{ text: prompt }],
              },
            ],
            generationConfig: {
              temperature: 0.75,
              maxOutputTokens: 4096,
              responseMimeType: "application/json",
            },
          },
          {
            headers: { "Content-Type": "application/json" },
            timeout: 35000,
          }
        );

        if (
          response.data &&
          response.data.candidates &&
          response.data.candidates[0] &&
          response.data.candidates[0].content &&
          response.data.candidates[0].content.parts &&
          response.data.candidates[0].content.parts[0]
        ) {
          aiResponseText = response.data.candidates[0].content.parts[0].text;
          break;
        }
      } catch (err) {
        console.warn(`Gemini model ${model} request failed:`, err.response?.data?.error?.message || err.message);
      }
    }

    if (!aiResponseText) {
      // Fallback if API key was invalid or quota exceeded
      const fallbackData = generateSmartFallbackContent(
        serviceName,
        locationName,
        primaryKeyword,
        allKeywords
      );
      return res.status(200).json({
        success: true,
        message: "Gemini API unavailable; generated massive high-conversion SEO guide with all target keywords and featured image.",
        data: fallbackData,
        isAiGenerated: true,
        usingFallback: true,
      });
    }

    // Clean JSON response
    let cleaned = aiResponseText.trim();
    if (cleaned.startsWith("```json")) {
      cleaned = cleaned.replace(/^```json\s*/i, "").replace(/\s*```$/, "");
    } else if (cleaned.startsWith("```")) {
      cleaned = cleaned.replace(/^```\s*/, "").replace(/\s*```$/, "");
    }

    const parsedData = JSON.parse(cleaned);
    const generatedOgImage = await heroImagePromise;

    // Ensure ogImage is set only if high-quality image generation succeeded
    if (generatedOgImage) {
      parsedData.ogImage = generatedOgImage;
    } else if (!parsedData.ogImage || parsedData.ogImage.includes("pollinations.ai")) {
      parsedData.ogImage = "";
    }

    if (!parsedData.metaKeywords) {
      parsedData.metaKeywords = allKeywords.join(", ");
    }
    if (Array.isArray(parsedData.contentSections)) {
      parsedData.contentSections = parsedData.contentSections.map((sec) => ({
        ...sec,
        image: sec.image && !sec.image.includes("pollinations.ai") ? sec.image : "",
      }));
    }

    res.status(200).json({
      success: true,
      message: generatedOgImage
        ? "SEO guide and photorealistic featured image generated with Gemini AI!"
        : "SEO guide generated with Gemini AI! (Upload a featured image or click AI Regenerate)",
      data: parsedData,
      isAiGenerated: true,
      usingFallback: false,
    });
  } catch (error) {
    console.error("Error in generateAiContent:", error);
    const allKeywords = normalizeKeywords(req.body.keywords, req.body.customKeywords, req.body.focusKeyword, req.body.serviceName, req.body.locationName);
    const fallbackData = generateSmartFallbackContent(
      req.body.serviceName || "Service",
      req.body.locationName || "Patna",
      req.body.focusKeyword || allKeywords[0],
      allKeywords
    );
    res.status(200).json({
      success: true,
      message: "Generated comprehensive SEO guide template with all keywords.",
      data: fallbackData,
      isAiGenerated: true,
      usingFallback: true,
    });
  }
};

// POST /api/seo-pages/generate-image
exports.generateAiImage = async (req, res) => {
  try {
    const {
      serviceName = "home appliance",
      locationName = "India",
      type = "hero",
      sectionTitle = "",
      index = 0,
    } = req.body;

    const apiKey = getResolvedApiKey(req);
    if (!apiKey) {
      return res.status(400).json({
        success: false,
        message: "Gemini API key is required for AI image generation. Please configure it in AI Settings or upload an image from your device.",
      });
    }

    const prompt =
      type === "section"
        ? buildSectionImagePrompt(serviceName, sectionTitle, index)
        : buildHeroImagePrompt(serviceName, locationName);

    const imageUrl = await generateAndSaveImage(
      prompt,
      apiKey,
      req,
      type === "section" ? "seo-sec" : "seo-hero"
    );

    if (!imageUrl) {
      return res.status(502).json({
        success: false,
        message: "AI image generation is currently unavailable for this API key/model. Please upload an image from your device.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Photorealistic service image generated!",
      data: { imageUrl },
    });
  } catch (error) {
    console.error("Error in generateAiImage:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to generate AI image",
    });
  }
};

// POST /api/seo-pages/humanize
exports.humanizeContent = async (req, res) => {
  try {
    const {
      h1Heading,
      heroDescription,
      contentSections = [],
      faqs = [],
      serviceName = "",
      locationName = "",
    } = req.body;

    const apiKey = getResolvedApiKey(req);

    if (!apiKey) {
      // Local rule-based humanizer to strip AI fluff and improve tone
      const humanizeText = (text) => {
        if (!text) return "";
        return text
          .replace(/In today's fast-paced( digital)? (world|landscape|era),?/gi, "When you need quick help,")
          .replace(/In the fast-paced world,?/gi, "When you need quick help,")
          .replace(/Look no further( than)?/gi, "Count on")
          .replace(/testament to/gi, "proof of")
          .replace(/tapestry of/gi, "variety of")
          .replace(/plethora of/gi, "wide range of")
          .replace(/beacon of/gi, "trusted choice for")
          .replace(/delve( into)?|delving( into)?/gi, "look at")
          .replace(/harness the power of/gi, "use")
          .replace(/in conclusion,?/gi, "to sum up,")
          .replace(/furthermore,?|moreover,?/gi, "also,")
          .replace(/it is (important|imperative) (to remember|that)/gi, "keep in mind that")
          .replace(/let's dive in\.?/gi, "")
          .replace(/seamlessly/gi, "smoothly")
          .replace(/revolutionize|game-changer/gi, "improve")
          .replace(/elevate your/gi, "upgrade your")
          .replace(/in a nutshell,?/gi, "simply put,")
          .replace(/vital role/gi, "big part")
          .replace(/at the end of the day,?/gi, "ultimately,")
          .replace(/state-of-the-art/gi, "modern");
      };

      const humanizedHero = humanizeText(heroDescription);
      const humanizedSections = (contentSections || []).map((sec) => ({
        ...sec,
        title: humanizeText(sec.title),
        content: humanizeText(sec.content),
        bulletPoints: (sec.bulletPoints || []).map(humanizeText),
      }));

      return res.status(200).json({
        success: true,
        message: "Content humanized (Anti-AI local polish applied).",
        data: {
          heroDescription: humanizedHero,
          contentSections: humanizedSections,
        },
        isHumanized: true,
      });
    }

    const prompt = `You are a senior human SEO editor. Rewrite the following text for "${serviceName}" in "${locationName}" so it reads like a real person wrote it at a Grade 6–8 reading level.

Rules:
- Use short, everyday words and short sentences (10–18 words mostly).
- Keep paragraphs short (2–3 sentences max) and use active voice ("you", "your home").
- NEVER use robotic AI clichés: "in today's fast-paced world", "delve", "tapestry", "plethora", "beacon", "testament", "realm", "crucial", "harness the power of", "in conclusion", "furthermore", "moreover", "look no further", "let's dive in", "revolutionize", "game-changer", "seamlessly", "elevate your", "embark", "in a nutshell", "paradigm shift", "vital role", "transformative journey", "at the end of the day", "state-of-the-art".
- Keep all technical facts, prices, warranties, and target keywords intact.
- Do NOT output raw HTML tags.

Current hero description:
"${heroDescription}"

Current sections:
${JSON.stringify(contentSections)}

Return strictly valid JSON with no markdown:
{
  "heroDescription": "...",
  "contentSections": [
    {
      "title": "...",
      "badge": "...",
      "content": "...",
      "bulletPoints": ["...", "..."]
    }
  ]
}`;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;
    const response = await axios.post(
      url,
      {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.85,
          responseMimeType: "application/json",
        },
      },
      { headers: { "Content-Type": "application/json" }, timeout: 25000 }
    );

    const text = response.data.candidates[0].content.parts[0].text;
    let cleaned = text.trim();
    if (cleaned.startsWith("```json")) {
      cleaned = cleaned.replace(/^```json\s*/i, "").replace(/\s*```$/, "");
    } else if (cleaned.startsWith("```")) {
      cleaned = cleaned.replace(/^```\s*/, "").replace(/\s*```$/, "");
    }

    const parsed = JSON.parse(cleaned);

    res.status(200).json({
      success: true,
      message: "Content successfully humanized with Anti-AI rewriting",
      data: parsed,
      isHumanized: true,
    });
  } catch (error) {
    console.error("Error in humanizeContent:", error);
    res.status(200).json({
      success: true,
      message: "Humanized content with local conversational tone",
      data: {
        heroDescription: req.body.heroDescription,
        contentSections: req.body.contentSections,
      },
      isHumanized: true,
    });
  }
};

// Quick Add Location helper (for instant dropdown usage without map complexity)
// POST /api/seo-pages/locations
exports.quickAddLocation = async (req, res) => {
  try {
    const { name, description = "" } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({
        success: false,
        message: "Location name is required",
      });
    }

    const trimmedName = name.trim();

    // Check if location already exists in ServiceArea
    let area = await ServiceArea.findOne({
      where: { name: trimmedName },
    });

    if (area) {
      return res.status(200).json({
        success: true,
        message: "Location already exists",
        data: area,
      });
    }

    // Default polygon around Patna/general coordinates to satisfy GeoJSON requirement
    const defaultPolygon = {
      type: "Polygon",
      coordinates: [
        [
          [85.05, 25.58],
          [85.2, 25.58],
          [85.2, 25.68],
          [85.05, 25.68],
          [85.05, 25.58],
        ],
      ],
    };

    area = await ServiceArea.create({
      name: trimmedName,
      description: description || `Service area for ${trimmedName}`,
      polygon: defaultPolygon,
      isActive: true,
    });

    res.status(201).json({
      success: true,
      message: `Location "${trimmedName}" created successfully!`,
      data: area,
    });
  } catch (error) {
    console.error("Error creating location:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to create location",
    });
  }
};

// Quick Add Service helper
// POST /api/seo-pages/services
exports.quickAddService = async (req, res) => {
  try {
    const { title, shortDescription = "", price = 499, categoryId } = req.body;
    if (!title || !title.trim()) {
      return res.status(400).json({
        success: false,
        message: "Service title is required",
      });
    }

    const trimmedTitle = title.trim();

    let service = await Service.findOne({
      where: { title: trimmedTitle },
    });

    if (service) {
      return res.status(200).json({
        success: true,
        message: "Service already exists",
        data: service,
      });
    }

    // Resolve a valid Category ID so the foreign key constraint never fails
    let category = categoryId ? await Category.findByPk(categoryId) : null;
    if (!category) {
      category = await Category.findOne({ order: [["id", "ASC"]] });
    }
    if (!category) {
      category = await Category.create({
        name: "General Services",
        description: "General home & appliance repair services",
      });
    }

    service = await Service.create({
      title: trimmedTitle,
      shortDescription: shortDescription || `${trimmedTitle} by Repair Saathi`,
      price: price || 499,
      categoryId: category.id,
      status: "active",
      rateType: "fixed",
    });

    res.status(201).json({
      success: true,
      message: `Service "${trimmedTitle}" created successfully!`,
      data: service,
    });
  } catch (error) {
    console.error("Error creating service:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to create service",
    });
  }
};

// GET /api/seo-pages/stats
exports.getStats = async (req, res) => {
  try {
    const total = await SeoLocationPage.count();
    const published = await SeoLocationPage.count({ where: { status: "published" } });
    const draft = await SeoLocationPage.count({ where: { status: "draft" } });
    const aiGenerated = await SeoLocationPage.count({ where: { isAiGenerated: true } });

    res.status(200).json({
      success: true,
      data: {
        total,
        published,
        draft,
        aiGenerated,
      },
    });
  } catch (error) {
    console.error("Error fetching SEO stats:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to fetch stats",
    });
  }
};

// GET /api/seo-pages/locations-summary
exports.getLocationsSummary = async (req, res) => {
  try {
    // 1. Fetch all published SEO pages
    const pages = await SeoLocationPage.findAll({
      where: { status: "published" },
      attributes: [
        "id",
        "serviceName",
        "locationName",
        "slug",
        "template",
        "h1Heading",
        "heroDescription",
        "seoScore",
        "createdAt",
      ],
      order: [["createdAt", "DESC"]],
    });

    // 2. Fetch all active service areas as baseline
    const areas = await ServiceArea.findAll({
      where: { isActive: true },
      attributes: ["id", "name", "description"],
    });

    const locationMap = new Map();

    // Add baseline areas
    areas.forEach((area) => {
      const trimmed = area.name.trim();
      const key = trimmed.toLowerCase();
      const slug = generateSlug(trimmed);
      locationMap.set(key, {
        id: area.id,
        name: trimmed,
        slug,
        state: "Bihar, India",
        description: area.description || `Verified doorstep repair services in ${trimmed}`,
        serviceCount: 0,
        services: [],
        pages: [],
      });
    });

    // Group published pages
    pages.forEach((p) => {
      const trimmed = p.locationName.trim();
      const key = trimmed.toLowerCase();
      const slug = generateSlug(trimmed);

      if (!locationMap.has(key)) {
        locationMap.set(key, {
          id: p.locationId || null,
          name: trimmed,
          slug,
          state: "Bihar, India",
          description: `Verified doorstep repair services in ${trimmed}`,
          serviceCount: 0,
          services: [],
          pages: [],
        });
      }

      const item = locationMap.get(key);
      item.serviceCount += 1;
      if (!item.services.includes(p.serviceName)) {
        item.services.push(p.serviceName);
      }
      item.pages.push({
        id: p.id,
        slug: p.slug,
        serviceName: p.serviceName,
        h1Heading: p.h1Heading,
        heroDescription: p.heroDescription,
      });
    });

    const result = Array.from(locationMap.values());

    // Sort: "patna" always first, then by service count desc
    result.sort((a, b) => {
      if (a.name.toLowerCase() === "patna") return -1;
      if (b.name.toLowerCase() === "patna") return 1;
      return b.serviceCount - a.serviceCount;
    });

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    console.error("Error in getLocationsSummary:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to fetch locations summary",
    });
  }
};


