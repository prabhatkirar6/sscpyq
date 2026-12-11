import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { AskAiAction, AskAiResponse } from '../src/types/content.ts';
import { getContentStore } from './contentStore.ts';
import { translateQuestionsToHindi, translateTextToHindiGtx } from './hindiTranslator.ts';

let cachedAi: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAi;
}

const ACTION_PROMPTS: Record<AskAiAction, string> = {
  SHORT_TRICK:
    'इस विशिष्ट प्रश्न के लिए यदि कोई वास्तविक, सटीक गणितीय शॉर्ट ट्रिक (जैसे अनुपात विधि, डिजिटल सम, मान-स्थापन, विकल्प जांच, या सीधा सूत्र शॉर्टकट) वास्तव में लागू होती है, तो वह शॉर्ट ट्रिक शुद्ध हिंदी में बताएं। यदि इस प्रश्न के लिए कोई वास्तविक शॉर्ट ट्रिक उपलब्ध नहीं है और इसे मानक चरणों से ही हल करना होगा, तो कोई टेम्पलेट या सामान्य ट्रिक बिल्कुल न बनाएं — सीधे लिखें: "इस प्रश्न के लिए शॉर्ट ट्रिक मेथड उपलब्ध नहीं है। विस्तृत चरण (Detailed Steps) नीचे दिए गए हैं:" और फिर शुद्ध हिंदी में चरण-दर-चरण हल लिखें।',
  DETAILED_SOLUTION:
    'इस प्रश्न का पूरा, स्पष्ट और चरण-दर-चरण (Detailed Steps) गणितीय हल शुद्ध हिंदी में लिखें।',
  EXPLAIN_CONCEPT:
    'इस प्रश्न के पीछे का मूल गणितीय सिद्धांत, मुख्य सूत्र और परीक्षा में उपयोग का तरीका शुद्ध हिंदी में समझाएं।',
  SIMPLE_HINDI:
    'इस पूरे प्रश्न, इसमें दी गई शर्तों और इसके हल को बिल्कुल आसान और शुद्ध हिंदी में समझाएं ताकि कोई भी छात्र सहजता से समझ सके।',
  WHY_OTHERS_WRONG:
    'सही उत्तर के अलावा बाकी विकल्प क्यों गलत हैं और छात्र सामान्यतः कौन-सी गणना भूल करके उन विकल्पों तक पहुँचते हैं, यह शुद्ध हिंदी में समझाएं।',
  EXPLAIN_MISTAKE:
    'छात्र ने जो उत्तर चुना है उसमें क्या संभावित गणना या सूत्र संबंधी भूल हुई होगी और सही विधि क्या है, यह विनम्र और शुद्ध हिंदी में समझाएं।',
  SIMILAR_EXAMPLE:
    'इसी अवधारणा पर आधारित एक नया मिलता-जुलता अभ्यास प्रश्न बनाएं और उसका पूरा हल शुद्ध हिंदी में दें। स्पष्ट लिखें कि यह नया उदाहरण अभ्यास हेतु निर्मित है।',
};

export async function generateAskAiExplanation(params: {
  canonicalId: string;
  action: AskAiAction;
  userAnswer?: string | null;
  customPrompt?: string;
}): Promise<AskAiResponse> {
  const store = getContentStore();
  const question = store.getQuestionWithRelated(params.canonicalId);
  if (!question) {
    throw new Error(`Question ${params.canonicalId} not found in knowledge base.`);
  }

  const ai = getAiClient();
  const kbRefs: { type: string; id: string; snippet: string }[] = [];

  for (const f of (question.relatedFormulas ?? []).slice(0, 4)) {
    kbRefs.push({
      type: 'Formula',
      id: `${f.formulaId} (${f.sourcePdfId} p.${f.pageNumber})`,
      snippet: f.formulaText,
    });
  }
  for (const r of (question.relatedRules ?? []).slice(0, 3)) {
    kbRefs.push({
      type: 'Rule',
      id: `${r.ruleId} (${r.sourcePdfId} p.${r.pageNumber})`,
      snippet: r.ruleText,
    });
  }
  for (const t of (question.relatedTricks ?? []).slice(0, 3)) {
    kbRefs.push({
      type: 'Trick',
      id: `${t.trickId} (${t.sourcePdfId} p.${t.pageNumber})`,
      snippet: t.trickText,
    });
  }

  const answerVerified =
    question.answerStatus === 'SOURCE_VERIFIED' ||
    question.answerStatus === 'MATHEMATICALLY_VERIFIED' ||
    question.answerStatus === 'VERIFIED_TEXT';

  const contextLines = [
    `Canonical Question ID: ${question.canonicalId}`,
    `Chapter: ${question.chapterNameHi ?? question.chapterNameEn ?? 'अवर्गीकृत'} (${question.chapterId ?? 'N/A'})`,
    `Concept: ${question.conceptNameHi ?? question.conceptNameEn ?? 'अवर्गीकृत'} (${question.conceptId ?? 'N/A'})`,
    `Exam Metadata: ${question.examMetadata.examName} ${question.examMetadata.examYear ?? ''} ${question.examMetadata.tier ?? ''} ${question.examMetadata.shift ?? ''}`.trim(),
    `Question Statement: ${question.questionText}`,
    question.options
      ? `Options: (a) ${question.options.a} | (b) ${question.options.b} | (c) ${question.options.c} | (d) ${question.options.d}`
      : 'Options: अनुपलब्ध।',
    `Answer Key Status: ${question.answerStatus} | Stored Key: ${answerVerified && question.correctAnswer ? question.correctAnswer : 'अपुष्ट'}`,
    question.hasSolution && question.solution
      ? `Extracted Solution: ${question.solution}`
      : 'Extracted Solution: अनुपलब्ध।',
    kbRefs.length > 0
      ? `Verified Formulas/Rules/Tricks:\n${kbRefs.map((k) => `- [${k.type} ${k.id}]: ${k.snippet}`).join('\n')}`
      : 'इस विशिष्ट प्रश्न के लिए कोई मिलान शॉर्ट ट्रिक उपलब्ध नहीं है।',
  ];

  const actionInstruction = ACTION_PROMPTS[params.action] ?? ACTION_PROMPTS.DETAILED_SOLUTION;
  const studentMistakeContext =
    params.userAnswer && params.userAnswer.trim()
      ? `छात्र द्वारा चुना गया विकल्प: (${params.userAnswer.trim()})`
      : '';
  const extraQuestion = params.customPrompt?.trim()
    ? `छात्र का अतिरिक्त प्रश्न: ${params.customPrompt.trim()}`
    : '';

  const systemInstruction = [
    'आप SSC CGL एवं SSC CHSL गणित के विशेषज्ञ शिक्षक हैं।',
    'कठोर भाषा नियम: पूरा उत्तर केवल शुद्ध हिंदी (देवनागरी लिपि) में लिखें। किसी भी प्रकार की हिंग्लिश (रोमन हिंदी) का प्रयोग न करें। केवल मानक गणितीय प्रतीक (+, −, ×, ÷, =, √, π, θ, x, y, a, b), संख्याएँ तथा परीक्षा नाम (SSC CGL, SSC CHSL, Tier I, Tier II) ही मूल रूप में रहें।',
    'सटीकता एवं शॉर्ट ट्रिक नीति:',
    '1. उत्तर की शुरुआत एक संक्षिप्त पंक्ति से करें जो बताए कि हल स्रोत-आधारित है या स्वतंत्र गणितीय विश्लेषण पर आधारित है।',
    '2. कभी भी बनावटी या टेम्पलेट शॉर्ट ट्रिक न लिखें। यदि प्रश्न पर वास्तविक गणितीय शॉर्टकट लागू नहीं होता, तो साफ लिखें कि "इस प्रश्न के लिए शॉर्ट ट्रिक मेथड उपलब्ध नहीं है" और फिर Detailed Steps (विस्तृत चरण) प्रदान करें।',
    '3. संक्षिप्त, सटीक और परीक्षा-केंद्रित चरण लिखें।',
  ].join('\n');

  const prompt = [
    '=== VERIFIED KNOWLEDGE BASE CONTEXT ===',
    ...contextLines,
    '',
    '=== STUDENT REQUEST ===',
    actionInstruction,
    studentMistakeContext,
    extraQuestion,
  ]
    .filter(Boolean)
    .join('\n');

  const aiModels: Array<{ model: string; thinkingLevel: ThinkingLevel }> = [
    { model: 'gemini-3.5-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL },
    { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW },
  ];
  if (ai) {
    for (const cfg of aiModels) {
      try {
        const response = await ai.models.generateContent({
          model: cfg.model,
          contents: prompt,
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: cfg.thinkingLevel },
          },
        });

        const explanation = (response.text ?? '').trim();
        if (explanation) {
          return {
            explanation,
            modelUsed: cfg.model,
            sourceGrounded: kbRefs.length > 0 || question.hasSolution,
            hasExtractedSolution: question.hasSolution,
            answerVerified,
            kbReferencesUsed: kbRefs,
          };
        }
      } catch (err) {
        console.warn(
          `Ask AI model ${cfg.model} failed:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  }

  const [hiQuestion] = await translateQuestionsToHindi([question]);
  const hiRefs = await Promise.all(
    kbRefs.map(async (r) => ({
      ...r,
      snippet: await translateTextToHindiGtx(r.snippet),
    })),
  );
  const hiParts: string[] = [];
  const chapterLabel = hiQuestion.chapterNameHi ?? 'गणित';
  const conceptLabel = hiQuestion.conceptNameHi ?? chapterLabel;

  hiParts.push(`स्रोत-आधारित सत्यापित विवरण (${chapterLabel} · ${conceptLabel}):`);
  if (params.action === 'SHORT_TRICK') {
    const matchedTricks = hiRefs.filter((r) => r.type === 'Trick');
    if (matchedTricks.length > 0) {
      hiParts.push(`\nसत्यापित शॉर्ट ट्रिक:\n${matchedTricks.map((t) => `• ${t.snippet}`).join('\n')}`);
    } else {
      hiParts.push('\nइस प्रश्न के लिए शॉर्ट ट्रिक मेथड उपलब्ध नहीं है। कृपया नीचे दिए गए विस्तृत चरण (Detailed Steps) देखें:');
    }
  }
  if (hiQuestion.correctAnswer) {
    hiParts.push(`सही विकल्प: (${hiQuestion.correctAnswer.toUpperCase()})`);
  }
  if (hiQuestion.hasSolution && hiQuestion.solution) {
    hiParts.push(`\nविस्तृत चरण (Detailed Steps):\n${hiQuestion.solution}`);
  }
  const formulaAndRuleRefs = hiRefs.filter((r) => r.type !== 'Trick');
  if (formulaAndRuleRefs.length > 0) {
    hiParts.push(`\nमुख्य सूत्र एवं नियम:\n${formulaAndRuleRefs.slice(0, 4).map((r) => `• ${r.snippet}`).join('\n')}`);
  }
  if (params.userAnswer && hiQuestion.correctAnswer && params.userAnswer.toLowerCase() !== hiQuestion.correctAnswer.toLowerCase()) {
    hiParts.push(
      `\nत्रुटि सुधार: आपने विकल्प (${params.userAnswer.toUpperCase()}) चुना था, जबकि सही उत्तर (${hiQuestion.correctAnswer.toUpperCase()}) है। ऊपर दिए गए चरणों की तुलना करके गणना की जाँच करें।`,
    );
  }

  return {
    explanation: hiParts.join('\n'),
    modelUsed: 'knowledge-base-hindi',
    sourceGrounded: hiRefs.length > 0 || hiQuestion.hasSolution,
    hasExtractedSolution: hiQuestion.hasSolution,
    answerVerified,
    kbReferencesUsed: hiRefs,
  };
}
