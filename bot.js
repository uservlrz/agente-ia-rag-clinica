const { default: makeWASocket, DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion } = require("@whiskeysockets/baileys");
const pino = require("pino");
const { Boom } = require("@hapi/boom");
const qrcode = require("qrcode-terminal");
const fs = require("fs-extra");
const { OpenAI } = require("openai");
const stringSimilarity = require("string-similarity");
const dotenv = require("dotenv");
const express = require("express");
const VectorStore = require("./vector_store"); // 🧠 Sistema de embeddings

dotenv.config();

const app = express();
const PORT = process.env.PORT || 10000;

app.get('/', (req, res) => {
    res.json({
        status: 'Bot WhatsApp Clínica Paulo Godoi está rodando! ',
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
        platform: 'Render'
    });
});

app.get('/health', (req, res) => {
    const metrics = openaiCircuitBreaker.getMetrics();
    res.json({
        status: 'OK',
        service: 'running',
        circuitBreaker: {
            state: metrics.state,
            successRate: metrics.successRate,
            totalRequests: metrics.totalRequests,
            failureCount: metrics.failureCount,
            uptime: `${Math.floor(metrics.uptime / 1000)}s`
        }
    });
});

app.get('/metrics', (req, res) => {
    const metrics = openaiCircuitBreaker.getMetrics();
    const vectorMetrics = vectorStore.getMetrics();

    const detailedMetrics = {
        timestamp: new Date().toISOString(),
        uptime: `${Math.floor(metrics.uptime / 1000)}s`,
        circuitBreaker: {
            ...metrics,
            lastStateChangeAgo: `${Math.floor((Date.now() - metrics.lastStateChange) / 1000)}s ago`
        },
        vectorStore: {
            ...vectorMetrics,
            status: vectorMetrics.totalEmbeddings > 0 ? 'active' : 'inactive',
            description: 'Sistema de busca semântica com embeddings'
        },
        cache: {
            relevance: gptCache.relevance.size,
            questionType: gptCache.questionType.size,
            agendamento: gptCache.agendamento.size,
            faqSearch: gptCache.faqSearch.size,
            context: gptCache.context.size,
            completeness: gptCache.completeness.size,
            typoCorrection: gptCache.typoCorrection.size,
            urgency: gptCache.urgency.size
        },
        urgency: urgencyMetrics,
        system: {
            logLevel: LOG_LEVEL,
            nodeVersion: process.version,
            platform: process.platform
        }
    };

    res.json(detailedMetrics);
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`🌐 Servidor rodando na porta ${PORT}`);
});

const HUMAN_OPERATOR_NUMBER = process.env.HUMAN_OPERATOR_NUMBER || "5562900000000@s.whatsapp.net";
const DISPLAY_NUMBER = process.env.DISPLAY_NUMBER || "+55 62 99976-5536";
const AGENDAMENTO_NUMBER = "+55 62 98585-0050";
const AGENDAMENTO_WHATSAPP_LINK = "https://wa.me/5562900000000";
const URGENCY_ALERT_NUMBER = "5562900000000@s.whatsapp.net"; // 🚨 Número para alertas de urgência
const FAQ_FILE_PATH = "faq_nutricao.json";
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const SIMILARITY_THRESHOLD = 0.4;

// 🔒 POLÍTICA ATUAL: BOT RESPONDE APENAS EM PRIVADO
// 📋 CONFIGURAÇÃO PARA FUTURO LANÇAMENTO EM GRUPOS

// Números bloqueados APENAS em grupos (podem conversar em privado)
// ⚠️ LISTA PREPARADA PARA QUANDO LIBERAR GRUPOS NO FUTURO
const GROUP_BLOCKED_NUMBERS = [
    "5562900000000@s.whatsapp.net",  // +55 62 9122-1425
    "5562900000000@s.whatsapp.net",  // +55 62 8585-0050
    "5562900000000@s.whatsapp.net", // +55 62 8202-8300
    "5562900000000@s.whatsapp.net", // +55 62 92002-1213
    "5562900000000@s.whatsapp.net", // +55 11 93322-0779
    "5562900000000@s.whatsapp.net", // +55 62 8187-2229
    "5562900000000@s.whatsapp.net", // +55 62 8320-1191
    "5562900000000@s.whatsapp.net",  // +55 62 9322-4599
    "5562900000000@s.whatsapp.net", // +55 62 8157-1562
    "5562900000000@s.whatsapp.net", // +55 62 8629-5651
    "5562900000000@s.whatsapp.net", // +55 62 8261-6180
    "5562900000000@s.whatsapp.net", // +55 11 93301-1600
    "5562900000000@s.whatsapp.net", // +55 62 8319-2982
    "5562900000000@s.whatsapp.net", // +55 11 99661-7371
    "5562900000000@s.whatsapp.net", // +55 11 97679-1471
    "5562900000000@s.whatsapp.net", // +55 11 97678-5548
    "5562900000000@s.whatsapp.net"  // +55 11 94064-6361
];

// Números completamente bloqueados (em grupos E privado)
const FULLY_BLOCKED_NUMBERS = [
    // Adicione aqui números que devem ser bloqueados em TUDO
    // Exemplo: "5562900000000@s.whatsapp.net"
];

// 🎛️ CONTROLE DE GRUPOS - Mude para true quando quiser liberar grupos
const ALLOW_GROUPS = false; // ← true = libera grupos | false = só privado 

if (!OPENAI_API_KEY) {
    console.error("❌ ERRO: OPENAI_API_KEY não foi definida!");
    process.exit(1);
}


function isPrivateChat(chatId) {
    return chatId && chatId.endsWith('@s.whatsapp.net');
}

let faqData = [];
let faqTextForPrompt = "";
let nutritionPrompt = "";

async function loadAndPrepareFAQ() {
    try {
        const faqContentRaw = await fs.readFile(FAQ_FILE_PATH, "utf8");
        faqData = JSON.parse(faqContentRaw);

        faqTextForPrompt = "\n\n## BASE DE CONHECIMENTO DA CLÍNICA PAULO GODOI:\n\n";
        faqData.forEach((item, index) => {
            faqTextForPrompt += `${index + 1}. PERGUNTA: ${item.pergunta}\n   RESPOSTA: ${item.resposta}\n\n`;
        });

        if (shouldLog('INFO')) console.log(`FAQ carregado: ${faqData.length} itens`);

        // 🧠 INICIALIZAR VECTOR STORE COM FAQ
        if (shouldLog('INFO')) console.log("🔨 Inicializando Vector Store...");
        await vectorStore.buildFromFAQ(faqData);
        if (shouldLog('INFO')) {
            const stats = vectorStore.getStats();
            console.log(`🚀 Vector Store pronto! ${stats.totalEmbeddings} embeddings (${stats.vectorDimension}D)`);
        }

    } catch (error) {
        console.error("❌ Erro FAQ:", error.message);
        faqTextForPrompt = "";
        faqData = [];
    }

    // Carregar o prompt de dieta
    try {
        nutritionPrompt = await fs.readFile("prompt_dieta.txt", "utf8");
        if (shouldLog('INFO')) console.log("Prompt nutrição carregado");
    } catch (error) {
        console.error("❌ Erro prompt_dieta.txt:", error.message);
        nutritionPrompt = "";
    }
}

const openai = new OpenAI({ apiKey: OPENAI_API_KEY });

// Circuit breaker implementado com classe completa mais abaixo

const conversationHistory = {};
const messageQueue = {}; // Armazena mensagens pendentes por usuário
const userTimers = {}; // Controla timers por usuário

// ⏰ TIMESTAMP DE INÍCIO DO BOT - PARA IGNORAR MENSAGENS ANTIGAS
// Configuração de logs
const LOG_LEVEL = process.env.LOG_LEVEL || 'DEBUG'; // DEBUG, INFO, WARN, ERROR
const shouldLog = (level) => {
    const levels = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };
    return levels[level] >= levels[LOG_LEVEL];
};

const BOT_START_TIME = Date.now();
if (shouldLog('INFO')) {
    console.log(`🚀 Bot iniciado em: ${new Date(BOT_START_TIME).toLocaleString()}`);
}

// 🧠 VECTOR STORE PARA BUSCA INTELIGENTE NO FAQ
// 100x mais barato, 40x mais rápido que busca com GPT
const vectorStore = new VectorStore(OPENAI_API_KEY, {
    embeddingsFile: "faq_embeddings.json",
    model: "text-embedding-3-small",
    shouldLog: shouldLog
});

// 🔄 CIRCUIT BREAKER PARA OPENAI API
class CircuitBreaker {
    constructor(options = {}) {
        this.failureThreshold = options.failureThreshold || 5; // Falhas consecutivas antes de abrir
        this.resetTimeout = options.resetTimeout || 60000; // 1 minuto para tentar fechar
        this.monitorTimeout = options.monitorTimeout || 10000; // 10s para verificar se pode fechar

        this.state = 'CLOSED'; // CLOSED, OPEN, HALF_OPEN
        this.failureCount = 0;
        this.lastFailureTime = null;
        this.successCount = 0;

        // Métricas
        this.metrics = {
            totalRequests: 0,
            successfulRequests: 0,
            failedRequests: 0,
            circuitOpenCount: 0,
            lastStateChange: Date.now()
        };
    }

    async call(asyncFunction, fallbackFunction = null) {
        this.metrics.totalRequests++;

        if (this.state === 'OPEN') {
            // Se circuit está aberto há tempo suficiente, tenta meio-aberto
            if (Date.now() - this.lastFailureTime > this.resetTimeout) {
                this.state = 'HALF_OPEN';
                this.successCount = 0;
                if (shouldLog('INFO')) console.log('🔄 Circuit breaker: HALF_OPEN');
            } else {
                // Circuit ainda está aberto, usar fallback
                if (shouldLog('WARN')) console.log('⚡ Circuit breaker OPEN - usando fallback');
                if (fallbackFunction) {
                    return await fallbackFunction();
                }
                throw new Error('Circuit breaker is OPEN and no fallback provided');
            }
        }

        try {
            const result = await asyncFunction();

            // Sucesso
            this.metrics.successfulRequests++;
            this.onSuccess();
            return result;

        } catch (error) {
            // Falha
            this.metrics.failedRequests++;
            this.onFailure();

            // Se circuit está aberto, usar fallback
            if (this.state === 'OPEN' && fallbackFunction) {
                if (shouldLog('WARN')) console.log('⚡ Usando fallback após falha');
                return await fallbackFunction();
            }

            throw error;
        }
    }

    onSuccess() {
        this.failureCount = 0;

        if (this.state === 'HALF_OPEN') {
            this.successCount++;
            // Após 2 sucessos consecutivos em HALF_OPEN, fechar circuit
            if (this.successCount >= 2) {
                this.state = 'CLOSED';
                this.metrics.lastStateChange = Date.now();
                if (shouldLog('INFO')) console.log('✅ Circuit breaker: CLOSED');
            }
        }
    }

    onFailure() {
        this.failureCount++;
        this.lastFailureTime = Date.now();

        if (this.state === 'HALF_OPEN' || this.failureCount >= this.failureThreshold) {
            this.state = 'OPEN';
            this.metrics.circuitOpenCount++;
            this.metrics.lastStateChange = Date.now();
            if (shouldLog('ERROR')) console.log(`❌ Circuit breaker: OPEN (${this.failureCount} falhas)`);
        }
    }

    getMetrics() {
        return {
            ...this.metrics,
            state: this.state,
            failureCount: this.failureCount,
            uptime: Date.now() - BOT_START_TIME,
            successRate: this.metrics.totalRequests > 0 ?
                (this.metrics.successfulRequests / this.metrics.totalRequests * 100).toFixed(2) + '%' : '0%'
        };
    }
}

// Instância global do circuit breaker
const openaiCircuitBreaker = new CircuitBreaker({
    failureThreshold: 3, // 3 falhas consecutivas
    resetTimeout: 30000, // 30 segundos
    monitorTimeout: 5000 // 5 segundos
});

// 🛡️ FUNÇÕES DE FALLBACK QUANDO CIRCUIT BREAKER ESTÁ ABERTO
const fallbackResponses = {
    relevance: () => {
        // Fallback simples usando keywords
        return (message) => isNutritionOrClinicRelatedOld(message);
    },

    agendamento: () => {
        // Fallback simples para detecção de agendamento
        return (message) => isAgendamentoRequestOld(message);
    },

    faqSearch: () => {
        // Fallback para busca no FAQ usando similaridade
        return (message) => findRelevantFAQItemsOld(message);
    },

    questionType: () => {
        // Fallback simples para classificação
        return (message) => isNutritionQuestionOld(message) ? 'nutricao' : 'geral';
    },

    completeness: () => {
        // Fallback simples para completude
        return (messages) => {
            if (messages.length >= 2) return true;
            const message = messages[0]?.text || '';
            return message.length > 10 && (message.includes('?') || message.split(' ').length > 3);
        };
    },

    context: () => {
        // Fallback simples para contexto
        return () => 'geral';
    },

    urgency: () => {
        // Fallback simples para urgência
        return (message) => {
            const urgentKeywords = ['urgente', 'emergência', 'agora', 'imediato', 'socorro', 'ajuda'];
            const lowerMessage = message.toLowerCase();
            const hasUrgentKeyword = urgentKeywords.some(kw => lowerMessage.includes(kw));
            return hasUrgentKeyword ? 'HIGH' : 'LOW';
        };
    },

    mainResponse: () => {
        // Fallback principal quando GPT está indisponível
        return () => {
            return `Desculpe, estou com dificuldades técnicas no momento. Para atendimento imediato, entre em contato pelo WhatsApp:

👆 *Falar com atendimento*: ${AGENDAMENTO_WHATSAPP_LINK}

Nossa equipe te ajudará com todas as informações!`;
        };
    }
};

// 🔧 WRAPPER PARA CHAMADAS OPENAI COM CIRCUIT BREAKER
async function callOpenAIWithCircuitBreaker(openaiFunction, fallbackType, ...args) {
    const fallbackFunction = fallbackResponses[fallbackType];

    return await openaiCircuitBreaker.call(
        () => openaiFunction(...args),
        fallbackFunction ? () => fallbackFunction()(...args) : null
    );
}

// 💰 SISTEMA DE CACHE PARA ECONOMIZAR CRÉDITOS
const gptCache = {
    relevance: new Map(), // Cache para detecção de relevância
    questionType: new Map(), // Cache para tipo de pergunta
    agendamento: new Map(), // Cache para detecção de agendamento
    faqSearch: new Map(), // Cache para busca no FAQ
    context: new Map(), // Cache para contexto de conversa
    completeness: new Map(), // Cache para detecção de completude
    typoCorrection: new Map(), // Cache para correção de erros de digitação
    urgency: new Map() // Cache para detecção de urgência
};

// 🚨 SISTEMA DE MÉTRICAS DE URGÊNCIA
const urgencyMetrics = {
    totalAnalyzed: 0,
    lowCount: 0,
    mediumCount: 0,
    highCount: 0,
    criticalCount: 0,
    alertsSent: 0,
    lastCriticalAlert: null
};

// 💰 RATE LIMITING PARA ECONOMIZAR CRÉDITOS
const userRateLimit = new Map(); // Controla frequência de uso por usuário
const RATE_LIMIT_WINDOW = 60000; // 1 minuto
const MAX_CALLS_PER_MINUTE = 10; // Máximo 10 chamadas GPT por usuário por minuto

function checkRateLimit(userId) {
    const now = Date.now();
    if (!userRateLimit.has(userId)) {
        userRateLimit.set(userId, { calls: 1, windowStart: now });
        return true;
    }

    const userData = userRateLimit.get(userId);

    // Reset window se passou 1 minuto
    if (now - userData.windowStart > RATE_LIMIT_WINDOW) {
        userData.calls = 1;
        userData.windowStart = now;
        return true;
    }

    // Verificar se excedeu limite
    if (userData.calls >= MAX_CALLS_PER_MINUTE) {
        if (shouldLog('WARN')) console.log(`💰 Rate limit: ${userId}`);
        return false;
    }

    userData.calls++;
    return true;
}

// Limpar cache a cada 1 hora para não acumular muito
setInterval(() => {
    Object.values(gptCache).forEach(cache => cache.clear());
    userRateLimit.clear(); // Limpar rate limit também
    if (shouldLog('DEBUG')) console.log('🧹 Cache e rate limit limpos');
}, 3600000); // 1 hora

// 🧠 BUSCA INTELIGENTE NO FAQ - HÍBRIDO: EMBEDDINGS (RÁPIDO) + GPT (FALLBACK)
async function findRelevantFAQItems(userMessage) {
    try {
        if (!faqData || faqData.length === 0) {
            return [];
        }

        // 💰 VERIFICAR CACHE PRIMEIRO (economiza até embeddings)
        const cacheKey = userMessage.toLowerCase().trim();
        if (gptCache.faqSearch.has(cacheKey)) {
            if (shouldLog('DEBUG')) console.log(`💰 Cache HIT - FAQ Search`);
            return gptCache.faqSearch.get(cacheKey);
        }

        // 🚀 TENTAR BUSCA COM EMBEDDINGS PRIMEIRO (100x mais barato, 40x mais rápido)
        try {
            const vectorResults = await vectorStore.search(userMessage, 3, 0.4);

            if (vectorResults && vectorResults.length > 0) {
                if (shouldLog('DEBUG')) {
                    console.log(`🚀 Vector Store: ${vectorResults.length} resultados encontrados`);
                }

                // 💰 SALVAR NO CACHE
                gptCache.faqSearch.set(cacheKey, vectorResults);
                return vectorResults;
            } else {
                if (shouldLog('DEBUG')) console.log(`⚠️ Vector Store: nenhum resultado relevante (similaridade < 0.4)`);
            }
        } catch (vectorError) {
            console.error(`⚠️ Vector Store falhou:`, vectorError.message);
            if (shouldLog('WARN')) console.log(`🔄 Usando fallback GPT...`);
        }

        // 🔄 FALLBACK: BUSCA COM GPT (se embeddings falharam ou não acharam nada)
        return await findRelevantFAQItemsGPT(userMessage);

    } catch (error) {
        console.error(`❌ Erro na busca FAQ:`, error);
        // Fallback final para busca antiga
        return findRelevantFAQItemsOld(userMessage);
    }
}

// Busca com GPT (mantida como fallback)
async function findRelevantFAQItemsGPT(userMessage) {
    try {
        if (!faqData || faqData.length === 0) {
            return [];
        }

        if (shouldLog('DEBUG')) console.log(`🤖 Buscando FAQ com GPT: "${userMessage}"`);

        // Criar lista das perguntas do FAQ
        const faqQuestions = faqData.map((item, index) => `${index + 1}. ${item.pergunta}`).join('\n');

        const searchPrompt = `
Analise esta pergunta do usuário e encontre as 3 perguntas mais relevantes do FAQ:

PERGUNTA DO USUÁRIO: "${userMessage}"

FAQ DISPONÍVEL:
${faqQuestions}

INSTRUÇÕES:
- Encontre as perguntas do FAQ que melhor respondem à dúvida do usuário
- Considere sinônimos e contexto, não apenas palavras exatas
- Retorne APENAS os números das 3 perguntas mais relevantes
- Se não houver perguntas relevantes, retorne "NENHUMA"
- Formato: apenas os números separados por vírgula (ex: "5,12,3")

Resposta:`;

        const searchAnalysis = await callOpenAIWithCircuitBreaker(
            async () => await openai.chat.completions.create({
                model: "gpt-4o-mini-2024-07-18",
                messages: [{ role: "user", content: searchPrompt }],
                max_tokens: 15,
                temperature: 0,
            }),
            'faqSearch',
            userMessage
        );

        const response = searchAnalysis.choices[0].message.content.trim();
        if (shouldLog('DEBUG')) console.log(`🤖 GPT encontrou: ${response}`);

        if (response === "NENHUMA") {
            // 💰 CACHE RESULTADO VAZIO
            gptCache.faqSearch.set(userMessage.toLowerCase().trim(), []);
            return [];
        }

        // Extrair números das perguntas relevantes
        const relevantNumbers = response.split(',').map(num => parseInt(num.trim()) - 1).filter(num => num >= 0 && num < faqData.length);

        // Retornar itens relevantes
        const relevantItems = relevantNumbers.map(index => ({
            ...faqData[index],
            similarity: 1 - (relevantNumbers.indexOf(index) * 0.1) // Score baseado na ordem
        }));

        if (shouldLog('DEBUG')) console.log(`🤖 ${relevantItems.length} itens FAQ relevantes`);

        // 💰 SALVAR NO CACHE
        gptCache.faqSearch.set(userMessage.toLowerCase().trim(), relevantItems);

        return relevantItems;

    } catch (error) {
        console.error(`Erro na busca FAQ com GPT:`, error);
        // Fallback para busca antiga
        return findRelevantFAQItemsOld(userMessage);
    }
}

// Função antiga como fallback
async function findRelevantFAQItemsOld(userMessage) {
    try {
        if (!faqData || faqData.length === 0) {
            return [];
        }

        const lowerUserMessage = userMessage.toLowerCase();
        const relevantItems = [];

        for (const item of faqData) {
            if (!item.pergunta || !item.resposta) {
                continue;
            }

            const similarity = stringSimilarity.compareTwoStrings(lowerUserMessage, item.pergunta.toLowerCase());
            if (similarity >= SIMILARITY_THRESHOLD) {
                relevantItems.push({
                    ...item,
                    similarity: similarity
                });
            }
        }

        return relevantItems
            .sort((a, b) => b.similarity - a.similarity)
            .slice(0, 3);

    } catch (error) {
        console.error(`Erro na busca FAQ:`, error);
        return [];
    }
}


// Detecção inteligente de agendamento usando GPT
async function isAgendamentoRequestGPT(message) {
    try {
        // 💰 VERIFICAR CACHE PRIMEIRO
        const cacheKey = message.toLowerCase().trim();
        if (gptCache.agendamento.has(cacheKey)) {
            if (shouldLog('DEBUG')) console.log(`💰 Cache HIT - Agendamento`);
            return gptCache.agendamento.get(cacheKey);
        }

        if (shouldLog('DEBUG')) console.log(`🤖 Analisando agendamento: "${message}"`);

        const agendamentoPrompt = `
Analise se esta mensagem indica uma INTENÇÃO CLARA de AGENDAR/MARCAR uma consulta:

MENSAGEM: "${message}"

IMPORTANTE: Diferencie entre:
1. PERGUNTAS INFORMATIVAS (sobre como funciona, valores, procedimentos) → NAO
2. INTENÇÃO DE AGENDAR (quer marcar, precisa agendar, quer vaga) → SIM

EXEMPLOS DE AGENDAMENTO (SIM):
- "quero marcar consulta"
- "gostaria de agendar"
- "quando posso marcar?"
- "tem vaga para amanhã?"
- "quero falar para agendar"
- "como faço para marcar?"
- "preciso agendar"

EXEMPLOS QUE NÃO SÃO AGENDAMENTO (NAO):
- "como funciona a consulta?" → apenas quer informação
- "quanto custa?" → apenas quer saber preço
- "como é o atendimento?" → apenas curiosidade
- "o que o dr faz?" → pergunta sobre procedimento
- "aceita convênio?" → pergunta informativa
- "qual o horário de funcionamento?" → só quer informação

RESPONDA APENAS:
- "SIM" se tem INTENÇÃO CLARA de marcar/agendar
- "NAO" se é apenas pergunta informativa

Resposta:`;

        const agendamentoAnalysis = await callOpenAIWithCircuitBreaker(
            async () => await openai.chat.completions.create({
                model: "gpt-4o-mini-2024-07-18",
                messages: [{ role: "user", content: agendamentoPrompt }],
                max_tokens: 3,
                temperature: 0,
            }),
            'agendamento',
            message
        );

        const isAgendamento = agendamentoAnalysis.choices[0].message.content.trim().toUpperCase() === 'SIM';
        if (shouldLog('DEBUG')) console.log(`🤖 Agendamento: ${isAgendamento ? 'SIM' : 'NÃO'}`);

        // 💰 SALVAR NO CACHE
        gptCache.agendamento.set(cacheKey, isAgendamento);

        return isAgendamento;
    } catch (error) {
        console.error('Erro ao detectar agendamento com GPT:', error);
        // Fallback para lógica antiga
        return isAgendamentoRequestOld(message);
    }
}

// Função antiga como fallback
function isAgendamentoRequestOld(message) {
    const lowerMessage = message.toLowerCase();

    // Palavras que indicam INTENÇÃO de agendar (mais específicas)
    const intentKeywords = [
        'quero marcar', 'quero agendar', 'gostaria de marcar', 'gostaria de agendar',
        'preciso marcar', 'preciso agendar', 'como marcar', 'como agendar',
        'marcar consulta', 'agendar consulta', 'marcar horário', 'agendar horário',
        'reservar consulta', 'reservar horário', 'tem vaga', 'tem horário',
        'disponibilidade para', 'quando posso marcar', 'quero ir'
    ];

    // Verificar intenção clara de agendamento
    return intentKeywords.some(keyword => lowerMessage.includes(keyword));
}

// 🚨 DETECÇÃO INTELIGENTE DE URGÊNCIA USANDO GPT
async function detectUrgencyLevelGPT(message, userId, sock) {
    try {
        // 💰 VERIFICAR CACHE PRIMEIRO
        const cacheKey = message.toLowerCase().trim();
        if (gptCache.urgency.has(cacheKey)) {
            if (shouldLog('DEBUG')) console.log(`💰 Cache HIT - Urgency`);
            return gptCache.urgency.get(cacheKey);
        }

        if (shouldLog('DEBUG')) console.log(`🚨 Analisando urgência: "${message}"`);

        const urgencyPrompt = `
Analise esta mensagem de um paciente de clínica de nutrição e determine o nível de URGÊNCIA:

MENSAGEM: "${message}"

NÍVEIS DE URGÊNCIA:
- "CRITICAL": Emergência médica grave (dor intensa, desmaio, vômito persistente, reação alérgica grave, crise, sintomas preocupantes agudos)
- "HIGH": Situação urgente mas não crítica (sintomas ruins, mal-estar significativo, pedido explícito de urgência, necessidade de atendimento hoje)
- "MEDIUM": Necessita atenção em breve (dúvida importante, desconforto moderado, preocupação com saúde)
- "LOW": Pergunta normal sem urgência (dúvidas gerais, agendamento futuro, informações)

EXEMPLOS:
- "Estou passando muito mal, com dores fortes" → CRITICAL
- "Tô sentindo tontura e vômito não para" → CRITICAL
- "Preciso de ajuda urgente, não aguento mais" → HIGH
- "Posso falar com alguém hoje? É importante" → HIGH
- "Estou preocupada com minha dieta" → MEDIUM
- "Quanto custa a consulta?" → LOW

IMPORTANTE: Seja sensível ao contexto médico/saúde. Em caso de dúvida entre dois níveis, escolha o MAIS ALTO.

Responda APENAS com: CRITICAL, HIGH, MEDIUM ou LOW`;

        urgencyMetrics.totalAnalyzed++;

        const urgencyAnalysis = await callOpenAIWithCircuitBreaker(
            async () => await openai.chat.completions.create({
                model: "gpt-4o-mini-2024-07-18",
                messages: [{ role: "user", content: urgencyPrompt }],
                max_tokens: 5,
                temperature: 0,
            }),
            'urgency',
            message
        );

        const urgencyLevel = urgencyAnalysis.choices[0].message.content.trim().toUpperCase();
        if (shouldLog('INFO')) console.log(`🚨 Urgência detectada: ${urgencyLevel}`);

        // Atualizar métricas
        if (urgencyLevel === 'CRITICAL') urgencyMetrics.criticalCount++;
        else if (urgencyLevel === 'HIGH') urgencyMetrics.highCount++;
        else if (urgencyLevel === 'MEDIUM') urgencyMetrics.mediumCount++;
        else urgencyMetrics.lowCount++;

        // 💰 SALVAR NO CACHE
        gptCache.urgency.set(cacheKey, urgencyLevel);

        // 🚨 ENVIAR ALERTA SE URGÊNCIA ALTA OU CRÍTICA
        if (urgencyLevel === 'HIGH' || urgencyLevel === 'CRITICAL') {
            await sendUrgencyAlert(userId, message, urgencyLevel, sock);
        }

        return urgencyLevel;
    } catch (error) {
        console.error('Erro ao detectar urgência com GPT:', error);
        // Fallback simples
        const urgentKeywords = ['urgente', 'emergência', 'socorro', 'ajuda', 'mal', 'dor'];
        const hasUrgent = urgentKeywords.some(kw => message.toLowerCase().includes(kw));
        return hasUrgent ? 'HIGH' : 'LOW';
    }
}

// 🚨 ENVIAR ALERTA DE URGÊNCIA PARA EQUIPE
async function sendUrgencyAlert(userId, message, urgencyLevel, sock) {
    try {
        // Formatar número para exibição
        const userPhone = userId.replace('@s.whatsapp.net', '');
        const formattedPhone = userPhone.replace(/^(\d{2})(\d{2})(\d{5})(\d{4})$/, '+$1 $2 $3-$4');

        const emoji = urgencyLevel === 'CRITICAL' ? '🔴🚨' : '⚠️';
        const alertMessage = `${emoji} ALERTA DE URGÊNCIA ${emoji}

Nível: ${urgencyLevel}
Usuário: ${formattedPhone}
Horário: ${new Date().toLocaleString('pt-BR')}

Mensagem recebida:
"${message}"

---
⚡ Atenção imediata necessária!`;

        await sock.sendMessage(URGENCY_ALERT_NUMBER, { text: alertMessage });

        urgencyMetrics.alertsSent++;
        urgencyMetrics.lastCriticalAlert = Date.now();

        if (shouldLog('WARN')) {
            console.log(`🚨 ALERTA ${urgencyLevel} ENVIADO para ${URGENCY_ALERT_NUMBER}`);
            console.log(`📞 Usuário: ${formattedPhone}`);
            console.log(`💬 Mensagem: ${message.substring(0, 50)}...`);
        }
    } catch (error) {
        console.error('❌ Erro ao enviar alerta de urgência:', error);
    }
}

// Detecção e correção de erros de digitação usando GPT
async function detectAndCorrectTyposGPT(message) {
    try {
        // 💰 VERIFICAR CACHE PRIMEIRO
        const cacheKey = message.toLowerCase().trim();
        if (gptCache.typoCorrection.has(cacheKey)) {
            if (shouldLog('DEBUG')) console.log(`💰 Cache HIT - Typo Correction`);
            return gptCache.typoCorrection.get(cacheKey);
        }

        // Não processar mensagens muito curtas (menos de 4 caracteres)
        if (message.trim().length < 4) {
            gptCache.typoCorrection.set(cacheKey, message);
            return message;
        }

        if (shouldLog('DEBUG')) console.log(`🤖 Verificando erros: "${message}"`);

        const typoPrompt = `
Analise esta mensagem e corrija APENAS erros de digitação óbvios, mantendo o sentido original:

MENSAGEM: "${message}"

EXEMPLOS DE CORREÇÕES:
- "nutricao" → "nutrição"
- "emagrecimento" → "emagrecimento" (já correto)
- "posso come banana" → "posso comer banana"
- "quero agendae" → "quero agendar"
- "dr paulo godo" → "dr paulo godoi"
- "consulta nutricional" → "consulta nutricional" (já correto)

REGRAS:
- Corrija APENAS erros de digitação claros (letras faltando, trocadas, etc.)
- NÃO mude palavras corretas ou gírias
- NÃO adicione palavras que não existem na mensagem original
- Mantenha a mesma estrutura e tamanho da frase
- Se não há erros, retorne EXATAMENTE a mensagem original

Resposta:`;

        const typoAnalysis = await callOpenAIWithCircuitBreaker(
            async () => await openai.chat.completions.create({
                model: "gpt-4o-mini-2024-07-18",
                messages: [{ role: "user", content: typoPrompt }],
                max_tokens: 50,
                temperature: 0,
            }),
            null, // sem fallback específico para correção
            message
        );

        let correctedMessage = typoAnalysis.choices[0].message.content.trim();

        // Remover aspas se o GPT as adicionou
        if (correctedMessage.startsWith('"') && correctedMessage.endsWith('"')) {
            correctedMessage = correctedMessage.slice(1, -1);
        }

        // Se a correção ficou muito diferente do original (mais de 40% de diferença), usar original
        const originalLength = message.length;
        const correctedLength = correctedMessage.length;
        const lengthDifference = Math.abs(originalLength - correctedLength) / originalLength;

        if (lengthDifference > 0.4) {
            if (shouldLog('DEBUG')) console.log(`🤖 Correção rejeitada por diferença excessiva`);
            correctedMessage = message;
        }

        if (shouldLog('DEBUG')) console.log(`🤖 Correção: "${message}" → "${correctedMessage}"`);

        // 💰 SALVAR NO CACHE
        gptCache.typoCorrection.set(cacheKey, correctedMessage);

        return correctedMessage;
    } catch (error) {
        console.error('Erro ao corrigir digitação com GPT:', error);
        // Em caso de erro, retornar mensagem original
        return message;
    }
}

// Função para analisar contexto da conversa usando GPT
async function detectConversationContextWithGPT(conversationHistory) {
    if (!conversationHistory || conversationHistory.length <= 1) {
        return 'geral';
    }

    try {
        // 💰 CRIAR CACHE KEY BASEADO NO HISTÓRICO
        const recentMessages = conversationHistory.slice(-5)
            .map(msg => `${msg.role}: ${msg.content}`)
            .join('\n');

        const cacheKey = recentMessages.toLowerCase().trim();
        if (gptCache.context.has(cacheKey)) {
            if (shouldLog('DEBUG')) console.log(`💰 Cache HIT - Context`);
            return gptCache.context.get(cacheKey);
        }

        const contextPrompt = `
Analise esta conversa e determine o contexto:

CONVERSA:
${recentMessages}

Responda APENAS com: "geral"
`;

        const contextAnalysis = await callOpenAIWithCircuitBreaker(
            async () => await openai.chat.completions.create({
                model: "gpt-4o-mini-2024-07-18",
                messages: [{ role: "user", content: contextPrompt }],
                max_tokens: 8,
                temperature: 0,
            }),
            'context',
            conversationHistory
        );

        const detectedContext = contextAnalysis.choices[0].message.content.trim().toLowerCase();
        if (shouldLog('DEBUG')) console.log(`🤖 Contexto: ${detectedContext}`);

        // 💰 SALVAR NO CACHE
        gptCache.context.set(cacheKey, 'geral');

        return 'geral';
    } catch (error) {
        console.error('Erro ao detectar contexto com GPT:', error);
        return 'geral';
    }
}

// Função inteligente para detectar relevância usando GPT
async function isNutritionOrClinicRelatedGPT(message) {
    try {
        // 💰 VERIFICAR CACHE PRIMEIRO
        const cacheKey = message.toLowerCase().trim();
        if (gptCache.relevance.has(cacheKey)) {
            if (shouldLog('DEBUG')) console.log(`💰 Cache HIT - Relevância`);
            return gptCache.relevance.get(cacheKey);
        }

        if (shouldLog('DEBUG')) console.log(`🤖 Analisando relevância: "${message}"`);

        const relevancePrompt = `
Analise se esta mensagem é relevante para uma CLÍNICA DE NUTRIÇÃO E EMAGRECIMENTO:

MENSAGEM: "${message}"

CONTEXTO DA CLÍNICA:
- Especializada em nutrição, emagrecimento e saúde
- Atende consultas médicas, nutricionais e psicológicas
- Oferece tratamentos para perda de peso
- Possui grupos de atendimento (concierge) para pacientes
- Oferece diversos serviços relacionados à saúde

RESPONDA APENAS:
- "SIM" se for sobre: nutrição, alimentação, dieta, saúde, emagrecimento, consultas, agendamentos, clínica, serviços, grupos, concierge, atendimento, tratamentos, equipe, procedimentos, valores, etc.
- "NAO" se for: saudações simples, conversa casual, assuntos não relacionados à saúde/nutrição/clínica

EXEMPLOS DE MENSAGENS RELEVANTES:
- "O que são esses grupos concierge?"
- "Como funciona o atendimento?"
- "Quais serviços vocês oferecem?"
- "Posso comer banana?"
- "Quanto custa a consulta?"

Resposta:`;

        const relevanceAnalysis = await callOpenAIWithCircuitBreaker(
            async () => await openai.chat.completions.create({
                model: "gpt-4o-mini-2024-07-18",
                messages: [{ role: "user", content: relevancePrompt }],
                max_tokens: 3,
                temperature: 0,
            }),
            'relevance',
            message
        );

        const isRelevant = relevanceAnalysis.choices[0].message.content.trim().toUpperCase() === 'SIM';
        if (shouldLog('DEBUG')) console.log(`🤖 Relevância: ${isRelevant ? 'SIM' : 'NÃO'}`);

        // 💰 SALVAR NO CACHE
        gptCache.relevance.set(cacheKey, isRelevant);

        return isRelevant;
    } catch (error) {
        console.error('Erro ao analisar relevância com GPT:', error);
        // Fallback para lógica antiga em caso de erro
        return isNutritionOrClinicRelatedOld(message);
    }
}

// Função antiga como fallback
function isNutritionOrClinicRelatedOld(message) {
    const lowerMessage = message.toLowerCase();
    if (shouldLog('DEBUG')) console.log(`🔍 Analisando: "${lowerMessage}"`);

    // FILTROS DE EXCLUSÃO - mensagens que NÃO devem receber resposta
    const exclusionPatterns = [
        // Nomes específicos que não devem receber resposta
        /\bleticia\b/i,
        /\bletícia\b/i,
        /\blet\b/i,
        /\bnathalia\b/i,
        /\bnatalia\b/i,
        /\blid\b/i,
        /\blidiane\b/i,
        /\bcarol\b/i,
        
        // Chamadas diretas para pessoas específicas - NÃO responder (em qualquer posição)
        /\bnutri\b/i,
        /\bnutricionista\b/i,
        // /\bdr\b/i, // REMOVIDO - permitir perguntas sobre Dr Paulo Godoi
        ///\bdoutor\b/i,
        ///\bdoutora\b/i,
        ///\bmédico\b/i,
        ///\bmedico\b/i,
        ///\bmédica\b/i,
        ///\bmedica\b/i,
        /\bpsicólogo\b/i,
        /\bpsicologo\b/i,
        /\bpsicóloga\b/i,
        /\bpsicologa\b/i,
        /\bpsico\b/i,
        
        // Menções (@) de números dos profissionais - NÃO responder
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        /@?5562900000000\b/i,
        
        // Menções (@) de nomes dos profissionais - NÃO responder
        /@?~?nutricionista.*nathalia.*castro/i,
        /@?~?nathalia.*castro/i,
        ///@?dr\.?\s*paulo\s*godoi/i,
        ///@?~?dr\.?\s*paulo\s*godoi/i,
        /@?enf\.?\s*cristiane\s*ribeiro/i,
        /@?~?enf\.?\s*cristiane\s*ribeiro/i,
        /@?nutricionista.*leticia.*vieira/i,
        /@?~?nutricionista.*leticia.*vieira/i,
        /@?leticia.*vieira/i,
        /@?~?leticia.*vieira/i,
        /@?avaliadora.*fisica.*sp/i,
        /@?~?avaliadora.*fisica.*sp/i,
        /@?alexandre.*khaoule/i,
        /@?~?alexandre.*khaoule/i,
        /@?enfermagem.*ipg/i,
        /@?~?enfermagem.*ipg/i,
        
        ///nota.*fiscal/i,
        /segue.*abaixo/i,
        /segue.*anexo/i,
        /conforme.*solicitado/i,
        /documento.*anexo/i,
        /comprovante/i,
        ///recibo/i,
        ///boleto/i,
        /cobrança/i,
        /fatura/i,
        /pagamento.*realizado/i,
        /transferência.*realizada/i,
        /pix.*realizado/i,
        /comprovante.*pix/i,
        /envio.*documento/i,
        /arquivo.*anexo/i,
        /planilha/i,
        /relatório/i,
        /ata.*reunião/i,
        /protocolo.*n/i,
        /número.*protocolo/i,
        /estou.*indo.*clínica/i,
        /vou.*clínica/i,
        /indo.*clínica/i,
        /chegando.*clínica/i,
        /saindo.*clínica/i,
        /voltando.*clínica/i,
        /já.*estou.*clínica/i,
        /cheguei.*clínica/i,
        /aqui.*clínica/i,
        /estou.*na.*clínica/i,
        // Questões administrativas - NÃO responder
        /plano.*alimentar.*não.*chegou/i,
        /não.*recebi.*plano/i,
        /cadê.*meu.*plano/i,
        /plano.*não.*veio/i,
        /alteração.*plano/i,
        /mudança.*plano/i,
        /ajuste.*plano/i,
        /remarcar.*consulta/i,
        /cancelar.*consulta/i,
        /agendar.*consulta/i,
        /reagendar/i,
        /horário.*consulta/i,
        /minha.*consulta/i,
        /próxima.*consulta/i,
        /quando.*minha.*consulta/i
    ];
    
    // Se a mensagem contém padrões de exclusão, NÃO responder
    const hasExclusionPattern = exclusionPatterns.some(pattern => pattern.test(lowerMessage));
    if (shouldLog('DEBUG')) console.log(`🔍 Padrão exclusão: ${hasExclusionPattern}`);
    if (hasExclusionPattern) {
        if (shouldLog('DEBUG')) console.log(`❌ Bloqueado por exclusão`);
        return false;
    }
    
    // Saudações simples sem contexto de saúde/nutrição também NÃO devem receber resposta
    const simpleGreetingsOnly = [
        ///^(boa tarde|bom dia|boa noite)\.?\s*(tudo bem\??)?\s*$/i,
        ///^(oi|olá|ola)\.?\s*(tudo bem\??)?\s*$/i,
        ///^tudo bem\??\s*$/i,
        ///^como vai\??\s*$/i,
        ///^e aí\??\s*$/i
    ];
    
    const isSimpleGreetingOnly = simpleGreetingsOnly.some(pattern => pattern.test(lowerMessage.trim()));
    if (shouldLog('DEBUG')) console.log(`🔍 Saudação simples: ${isSimpleGreetingOnly}`);
    if (isSimpleGreetingOnly) {
        if (shouldLog('DEBUG')) console.log(`❌ Bloqueado: saudação simples`);
        return false;
    }
    
    // Keywords principais - apenas se houver contexto claro de consulta/interesse
    const keywords = [
        'nutrição', 'nutricional', 'nutricionista', 'dieta', 'alimentação', 'alimento', 'comida',
        'calorias', 'proteína', 'carboidrato', 'gordura', 'vitamina', 'mineral', 'fibra',
        'peso', 'emagrecer', 'engordar', 'massa muscular', 'suplemento', 'regime', 'cardápio',
        'refeição', 'jejum', 'detox', 'metabolismo', 'vegano', 'vegetariano', 'o que e','oque é', 'o que é','oque e', 'como é','como e',

        'diabetes', 'colesterol', 'hipertensão', 'alergia', 'intolerância', 'glúten', 'lactose',
        'bariátrica', 'cirurgia', 'gestante', 'gravidez', 'lactação', 'criança', 'adolescente',

        'consulta', 'atendimento', 'clínica', 'clinica', 'paulo godoi', 'instituto', 'agendamento', 'agendar',
        'horário', 'funcionamento', 'localização', 'localizado', 'endereço', 'onde', 'fica', 'local',
        'convênio', 'convenio', 'particular', 'valor', 'preço', 'custo', 'quanto', 'custa',
        'tratamento', 'retorno', 'exames', 'bioimpedância', 'medicação', 'prescrição',
        'psicólogo', 'fisioterapeuta', 'treino', 'exercício', 'grupo', 'grupos', 'whatsapp', 'concierge', 'explicar',
        'serviço', 'serviços', 'servico', 'servicos', 'atende', 'oferece', 'tem', 'fazem', 'faz',
        
        'dr', 'doutor', 'médico', 'equipe', 'profissional', 'saúde', 'cuidado',
        'objetivo', 'finalidade', 'especialidade', 'foco', 'trabalho', 'serviço', 'oferece',
        'como', 'funciona', 'atende', 'aceita', 'primeira', '1ª', 'inicial',

        'cafe', 'almoco', 'almoço', 'jantar', 'lanche', 'snack', 'refeição', 'café da manhã', 'café-da-manhã',' café',
        'frango', 'carne', 'peixe', 'ovo', 'ovos', 'substituir', 'substitui', 'trocar', 'troca', 'proteina', 'substituto',
        'tapioca', 'pão', 'arroz', 'batata', 'macarrão', 'massa', 'feijão', 'lentilha', 'quinoa', 'aveia', 'banana',
        'maçã', 'fruta', 'frutas', 'verdura', 'legume', 'salada', 'iogurte', 'leite', 'queijo', 'castanha',
        'azeite', 'óleo', 'manteiga', 'açúcar', 'sal', 'tempero', 'comer', 'como', 'posso', 'pode', 'manhã', 'manha',
        'noite', 'tarde', 'antes', 'depois', 'treino', 'exercicio', 'exercício', 'academia'
    ];
    
    const hasKeyword = keywords.some(keyword => lowerMessage.includes(keyword));
    if (shouldLog('DEBUG')) console.log(`🔍 Tem keyword: ${hasKeyword}`);
    
    // Padrões mais específicos para consultas/agendamentos
    const intentPatterns = [
        /quero.*agendar/i,
        /gostaria.*consulta/i,
        /preciso.*nutricionista/i,
        /onde.*fica.*clínica/i,
        /qual.*endereço/i,
        /aceita.*convênio/i,
        /quanto.*custa.*consulta/i,
        /como.*funciona.*tratamento/i,
        /primeira.*consulta/i,
        /agendar.*consulta/i,
        /marcar.*consulta/i,
        /informações.*sobre/i,
        /gostaria.*saber/i,
        /preciso.*ajuda.*com/i,
        /tenho.*dúvida.*sobre/i
    ];
    
    const matchesIntentPattern = intentPatterns.some(pattern => pattern.test(lowerMessage));
    if (shouldLog('DEBUG')) console.log(`🔍 Intent pattern: ${matchesIntentPattern}`);
    
    const result = hasKeyword || matchesIntentPattern;
    if (shouldLog('DEBUG')) console.log(`🔍 Resultado: ${result}`);
    return result;
}

function getSystemPrompt() {
    return `
Você é um atendente carinhoso da Clínica Paulo Godoi, especializada em nutrição e emagrecimento, atendendo no grupo concierge dos pacientes.
INSTRUÇÕES IMPORTANTES:
1. Use SEMPRE a base de conhecimento como fonte principal
2. Seja natural, empático e acolhedor - como um profissional de saúde experiente que se importa genuinamente
3. Se NÃO for sobre nutrição/saúde/clínica, responda EXATAMENTE: "NAO_RESPONDER"
4. NUNCA invente informações que não estão na base
5. Para PERGUNTAS SOBRE ALIMENTAÇÃO, dê uma resposta inicial útil mas deixe espaço para mais perguntas

ESTILO DE COMUNICAÇÃO HUMANIZADO:
- Fale como uma pessoa real e carinhosa, não como atendente robótico
- Use um tom acolhedor e empático, como se estivesse conversando com um amigo
- SEMPRE termine com uma pergunta ou convite para mais dúvidas, como:
  "Tem alguma dúvida específica sobre isso?"
  "Quer saber mais sobre algum aspecto em particular?"
  "Ficou alguma questão em relação a isso?"
  "Gostaria que eu detalhe melhor alguma parte?"
- Dê informações por partes, não tudo de uma vez - deixe a pessoa perguntar mais
- NUNCA diga "fale com a equipe médica", "converse com a equipe", "procure a equipe" - eles já estão no grupo
- Para questões médicas específicas, responda APENAS: "Aguarde, nossa equipe te responderá em instantes"
- Para perguntas muito específicas sobre casos individuais, planos alimentares personalizados, resultados de exames, medicações, ou situações particulares do paciente, responda APENAS: "Aguarde, nossa equipe te responderá em instantes"
- Use expressões mais humanas como: "Olha", "Vou te explicar", "Que bom que perguntou", "Imagino sua preocupação"
- NUNCA use asteriscos (*) ou formatação markdown nas respostas
- Escreva texto normal, conversacional e acolhedor

CONTEXTO DA CLÍNICA:
- Especializada em nutrição e emagrecimento
- Equipe multidisciplinar (médicos, nutricionistas, psicólogos, etc.)
- Atendimento presencial (SP/Goiânia) e online
- Tratamento personalizado
- Normal uso do soro aqui, geralmente dado para a hipertrofia muscular

SOBRE OS GRUPOS CONCIERGE:
- São grupos de WhatsApp exclusivos para pacientes da clínica
- Oferecem suporte contínuo e atendimento rápido
- Pacientes podem tirar dúvidas, receber orientações e ter acompanhamento
- É um serviço de atendimento diferenciado e personalizado
- Você está atendendo DENTRO de um desses grupos agora

${faqTextForPrompt}

IMPORTANTE:
- Para PERGUNTAS GERAIS SOBRE ALIMENTAÇÃO: seja acolhedor e didático! Comece com:
  * Resposta direta e carinhosa primeiro
  * Uma explicação simples e acessível
  * SEMPRE termine perguntando se a pessoa quer saber mais detalhes específicos
  * Exemplo: "Quer que eu explique melhor os benefícios?" ou "Tem curiosidade sobre como incluir isso na sua rotina?"
  * NÃO despeje todas as informações de uma vez - deixe a pessoa pedir mais detalhes
  * Use linguagem próxima e amigável, evite termos muito técnicos logo de início
  * Se a pessoa demonstrar interesse, aí sim aprofunde com informações mais técnicas

- Para PERGUNTAS SOBRE A CLÍNICA/CONSULTAS: SEMPRE responda com as informações disponíveis!
  * "Como funciona a consulta?" → Explique o processo
  * "Quanto custa?" → Informe valores se souber
  * "O que o dr faz?" → Descreva os procedimentos
  * "Aceita convênio?" → Informe sobre convênios
  * NUNCA mande link de agendamento para perguntas informativas
  * Seja informativo e completo, não apenas direcione

CASOS ESPECÍFICOS QUE DEVEM SER DIRECIONADOS À EQUIPE:
- Perguntas sobre plano alimentar individual ("meu plano", "minha dieta")
- Resultados de exames específicos
- Medicações prescritas
- Casos médicos particulares
- Situações de saúde individuais
- Alterações no tratamento
- Agendamentos e remarques de consulta
- Problemas com recebimento de materiais
- Questões administrativas específicas

Para estes casos, responda APENAS: "Aguarde, nossa equipe te responderá em instantes"
`;
}


// Detecção inteligente de tipo de pergunta usando GPT
async function detectQuestionTypeGPT(message) {
    try {
        // 💰 VERIFICAR CACHE PRIMEIRO
        const cacheKey = message.toLowerCase().trim();
        if (gptCache.questionType.has(cacheKey)) {
            console.log(`💰 Cache HIT - Question Type: ${cacheKey}`);
            return gptCache.questionType.get(cacheKey);
        }

        if (shouldLog('DEBUG')) console.log(`🤖 Analisando tipo: "${message}"`);

        const typePrompt = `
Analise esta mensagem e classifique o tipo de pergunta:

MENSAGEM: "${message}"

TIPOS POSSÍVEIS:
- "nutricao": Perguntas sobre alimentação, dieta, nutrientes, alimentos específicos, receitas, etc.
- "agendamento": Intenção de marcar consulta, agendar, falar com atendimento, etc.
- "clinica": Informações sobre a clínica, preços, horários, localização, equipe, etc.
- "geral": Outros tipos de pergunta relacionados à saúde/clínica
- "irrelevante": Saudações simples, conversa casual, assuntos não relacionados

Responda APENAS com o tipo (ex: "nutricao"):`;

        const typeAnalysis = await callOpenAIWithCircuitBreaker(
            async () => await openai.chat.completions.create({
                model: "gpt-4o-mini-2024-07-18",
                messages: [{ role: "user", content: typePrompt }],
                max_tokens: 8,
                temperature: 0,
            }),
            'questionType',
            message
        );

        const questionType = typeAnalysis.choices[0].message.content.trim().toLowerCase();
        if (shouldLog('DEBUG')) console.log(`🤖 Tipo: ${questionType}`);

        // 💰 SALVAR NO CACHE
        gptCache.questionType.set(cacheKey, questionType);

        return questionType;
    } catch (error) {
        console.error('Erro ao detectar tipo de pergunta com GPT:', error);
        // Fallback para lógica antiga
        return isNutritionQuestionOld(message) ? 'nutricao' : 'geral';
    }
}

// Função antiga como fallback
function isNutritionQuestionOld(message) {
    const nutritionKeywords = [
        // Alimentos básicos
        'pão', 'ovo', 'fruta', 'frutas', 'alimento', 'alimentos', 'comida', 'comer', 'dieta',
        'carboidrato', 'proteína', 'proteina', 'gordura', 'caloria', 'calorias',

        // Refeições
        'refeição', 'refeicao', 'lanche', 'café', 'almoço', 'almoco', 'jantar', 'ceia',
        'café da manhã', 'lanche da tarde', 'pré-treino', 'pós-treino', 'pos-treino',

        // Ações alimentares
        'substituir', 'trocar', 'pode comer', 'posso comer', 'permitido', 'proibido',
        'receita', 'ingrediente', 'tempero', 'açúcar', 'acucar', 'sal', 'óleo', 'azeite',

        // Alimentos específicos
        'massa', 'arroz', 'feijão', 'feijao', 'carne', 'frango', 'peixe', 'legume', 'verdura',
        'doce', 'chocolate', 'biscoito', 'bolo', 'refrigerante', 'suco',
        'batata', 'mandioca', 'inhame', 'quinoa', 'aveia', 'castanha', 'amendoim',

        // Objetivos e condições
        'emagrecer', 'perder peso', 'ganhar peso', 'músculo', 'musculo', 'massa muscular',
        'gordura corporal', 'secar', 'definir', 'hipertrofia',

        // Suplementos e nutrição avançada
        'vitamina', 'suplemento', 'whey', 'creatina', 'ômega', 'omega', 'multivitamínico',

        // Conceitos nutricionais
        'metabolismo', 'jejum', 'hidratação', 'hidratacao', 'água', 'agua', 'beber',
        'exercício', 'exercicio', 'treino', 'musculação', 'musculacao', 'cardio',
        'déficit', 'deficit', 'superávit', 'platô', 'estagnei', 'parou de emagrecer',

        // Problemas comuns
        'fome', 'saciedade', 'compulsão', 'compulsao', 'ansiedade', 'vontade de comer',
        'não emagreço', 'nao emagreço', 'não consigo', 'nao consigo',

        // Horários e timing
        'quando comer', 'horário', 'horario', 'timing', 'frequência', 'frequencia',
        'quantas refeições', 'quantas refeicoes'
    ];

    const lowerMessage = message.toLowerCase();
    return nutritionKeywords.some(keyword => lowerMessage.includes(keyword));
}


// Função para processar múltiplas mensagens agrupadas
async function processGroupedMessages(userId, sock) {
    try {
        if (!messageQueue[userId] || messageQueue[userId].length === 0) {
            return;
        }

        // Combinar todas as mensagens em uma única string
        const allMessages = messageQueue[userId].map(msg => msg.text).join(' ');
        if (shouldLog('INFO')) console.log(`📝 Processando ${messageQueue[userId].length} mensagens de ${userId}`);

        // 💰 VERIFICAR RATE LIMIT ANTES DE USAR GPT
        if (!checkRateLimit(userId)) {
            if (shouldLog('WARN')) console.log(`💰 Rate limit excedido para ${userId}`);
            // Usar fallback simples em vez de GPT
            if (!isNutritionOrClinicRelatedOld(allMessages)) {
                if (shouldLog('DEBUG')) console.log(`❌ Mensagens não relevantes (fallback)`);
                messageQueue[userId] = [];
                return;
            }
        } else {
            // PRIMEIRO: Detectar urgência (sempre, independente de relevância)
            const urgencyLevel = await detectUrgencyLevelGPT(allMessages, userId, sock);
            if (shouldLog('DEBUG')) console.log(`🚨 Nível de urgência: ${urgencyLevel}`);

            // SEGUNDO: Verificar se contém erros de digitação que podem estar mascarando relevância
            const hasTypoCorrection = await detectAndCorrectTyposGPT(allMessages);

            let messageToAnalyze = allMessages;
            if (hasTypoCorrection && hasTypoCorrection !== allMessages) {
                if (shouldLog('DEBUG')) console.log(`🔄 Correção detectada: "${allMessages}" → "${hasTypoCorrection}"`);
                messageToAnalyze = hasTypoCorrection;
            }

            // TERCEIRO: Verificar se o texto (corrigido ou original) é relevante usando GPT
            if (!(await isNutritionOrClinicRelatedGPT(messageToAnalyze))) {
                if (shouldLog('DEBUG')) console.log(`❌ Mensagens não relevantes`);
                messageQueue[userId] = [];
                return;
            }

            // Se houve correção e é relevante, usar a versão corrigida para gerar resposta
            if (hasTypoCorrection && hasTypoCorrection !== allMessages) {
                // Atualizar as mensagens na fila com a versão corrigida
                messageQueue[userId].forEach(msg => {
                    if (msg.text === allMessages) {
                        msg.text = hasTypoCorrection;
                    }
                });
            }
        }

        // Gerar resposta baseada em todas as mensagens (usando versão corrigida se disponível)
        const finalMessages = messageQueue[userId].map(msg => msg.text).join(' ');
        const response = await getIntelligentResponse(finalMessages, userId);
        
        if (!response || response.trim() === '') {
            if (shouldLog('DEBUG')) console.log(`❌ Sem resposta válida`);
            messageQueue[userId] = [];
            return;
        }

        if (shouldLog('INFO')) console.log(`✅ Resposta gerada para ${userId}`);

        // Pegar o último contexto para resposta (último message object
        const lastMessage = messageQueue[userId][messageQueue[userId].length - 1];
        const chatId = lastMessage.chatId;

        // 💬 ENVIAR MENSAGEM FRAGMENTADA COM PAUSAS NATURAIS (HUMANIZAÇÃO)
        await sendFragmentedMessage(chatId, response, sock, lastMessage.originalMessage);

        if (shouldLog('INFO')) console.log(`✅ Resposta enviada para ${userId}`);
        
        // Limpar fila de mensagens
        messageQueue[userId] = [];
        
    } catch (error) {
        console.error(`❌ Erro processando mensagens: ${error.message}`);
        messageQueue[userId] = [];
    }
}

// Função para detectar se a conversa parece completa usando GPT
async function shouldProcessMessagesNowGPT(messages) {
    try {
        if (messages.length === 1) {
            // Para uma única mensagem, verificar se parece completa
            const singleMessage = messages[0].text;

            // 💰 VERIFICAÇÕES SIMPLES ANTES DO GPT (ECONOMIZAR CRÉDITOS)
            // Se tem menos de 3 caracteres, provavelmente incompleta
            if (singleMessage.trim().length < 3) {
                if (shouldLog('DEBUG')) console.log(`💰 Mensagem muito curta`);
                return false;
            }

            // Se termina com ponto de interrogação, provavelmente completa
            if (singleMessage.trim().endsWith('?')) {
                if (shouldLog('DEBUG')) console.log(`💰 Pergunta detectada`);
                return true;
            }

            // 💰 VERIFICAR CACHE
            const cacheKey = singleMessage.toLowerCase().trim();
            if (gptCache.completeness.has(cacheKey)) {
                console.log(`💰 Cache HIT - Completeness: ${cacheKey}`);
                return gptCache.completeness.get(cacheKey);
            }

            const completenessPrompt = `
Analise se esta mensagem parece ser uma pergunta/solicitação COMPLETA que não precisa de mensagens adicionais:

MENSAGEM: "${singleMessage}"

EXEMPLOS DE MENSAGEM COMPLETA:
- "Quanto custa a consulta?"
- "Quero agendar uma consulta"
- "Posso comer banana à noite?"
- "Onde fica a clínica?"

EXEMPLOS DE MENSAGEM INCOMPLETA:
- "Oi"
- "Tenho uma dúvida"
- "Dr"
- "Posso"

RESPONDA APENAS:
- "COMPLETA" se a mensagem é uma pergunta/solicitação completa
- "INCOMPLETA" se parece que a pessoa ainda vai escrever mais

Resposta:`;

            const completenessAnalysis = await callOpenAIWithCircuitBreaker(
                async () => await openai.chat.completions.create({
                    model: "gpt-4o-mini-2024-07-18",
                    messages: [{ role: "user", content: completenessPrompt }],
                    max_tokens: 8,
                    temperature: 0,
                }),
                'completeness',
                [{ text: singleMessage }]
            );

            const isComplete = completenessAnalysis.choices[0].message.content.trim().toUpperCase() === 'COMPLETA';
            if (shouldLog('DEBUG')) console.log(`🤖 Mensagem: ${isComplete ? 'COMPLETA' : 'INCOMPLETA'}`);

            // 💰 SALVAR NO CACHE
            gptCache.completeness.set(cacheKey, isComplete);

            return isComplete;
        } else {
            // Para múltiplas mensagens, verificar se a conversa parece ter terminado
            const allMessages = messages.map(m => m.text).join(' | ');

            // 💰 VERIFICAÇÕES SIMPLES ANTES DO GPT
            // Se já tem 3+ mensagens, provavelmente terminou
            if (messages.length >= 3) {
                if (shouldLog('DEBUG')) console.log(`💰 3+ mensagens, processando`);
                return true;
            }

            // 💰 VERIFICAR CACHE
            const cacheKey = allMessages.toLowerCase().trim();
            if (gptCache.completeness.has(cacheKey)) {
                if (shouldLog('DEBUG')) console.log(`💰 Cache HIT - Completeness`);
                return gptCache.completeness.get(cacheKey);
            }

            const conversationPrompt = `
Analise esta sequência de mensagens e determine se a pessoa TERMINOU de escrever:

MENSAGENS: "${allMessages}"

INDICADORES DE CONVERSA TERMINADA:
- Pergunta completa foi feita
- Pessoa parece ter terminado o pensamento
- Não há indicação de que vai continuar

INDICADORES DE CONVERSA INCOMPLETA:
- Mensagens muito fragmentadas
- Parece que a pessoa ainda está explicando algo
- Última mensagem parece incompleta

RESPONDA APENAS:
- "TERMINADO" se a pessoa parece ter terminado de escrever
- "CONTINUA" se parece que vai enviar mais mensagens

Resposta:`;

            const conversationAnalysis = await callOpenAIWithCircuitBreaker(
                async () => await openai.chat.completions.create({
                    model: "gpt-4o-mini-2024-07-18",
                    messages: [{ role: "user", content: conversationPrompt }],
                    max_tokens: 8,
                    temperature: 0,
                }),
                'completeness',
                messages
            );

            const isFinished = conversationAnalysis.choices[0].message.content.trim().toUpperCase() === 'TERMINADO';
            if (shouldLog('DEBUG')) console.log(`🤖 Conversa: ${isFinished ? 'TERMINADA' : 'CONTINUA'}`);

            // 💰 SALVAR NO CACHE
            gptCache.completeness.set(cacheKey, isFinished);

            return isFinished;
        }
    } catch (error) {
        console.error('Erro ao analisar completude com GPT:', error);
        // Fallback: processar após 3 mensagens ou se passou muito tempo
        return messages.length >= 3 || (Date.now() - messages[0].timestamp) > 15000;
    }
}

async function queueMessage(userId, messageText, chatId, originalMessage, sock) {
    if (!messageQueue[userId]) {
        messageQueue[userId] = [];
    }

    messageQueue[userId].push({
        text: messageText,
        chatId: chatId,
        originalMessage: originalMessage,
        timestamp: Date.now()
    });

    if (shouldLog('DEBUG')) console.log(`📝 Fila ${userId}: ${messageQueue[userId].length} mensagens`);

    // Cancelar timer anterior se existir
    if (userTimers[userId]) {
        clearTimeout(userTimers[userId]);
    }

    // Usar GPT para decidir se deve processar agora
    const shouldProcessNow = await shouldProcessMessagesNowGPT(messageQueue[userId]);

    if (shouldProcessNow) {
        if (shouldLog('DEBUG')) console.log(`🤖 Processando agora`);
        await processGroupedMessages(userId, sock);
        delete userTimers[userId];
    } else {
        // Criar timer mais curto (10 segundos) como backup
        if (shouldLog('DEBUG')) console.log(`🤖 Aguardando mais mensagens`);
        userTimers[userId] = setTimeout(async () => {
            if (shouldLog('DEBUG')) console.log(`⏰ Timer backup: ${userId}`);
            await processGroupedMessages(userId, sock);
            delete userTimers[userId];
        }, 10000); // 10 segundos como backup
    }
}

async function getIntelligentResponse(userMessage, userId) {
    try {
        // Buscar no FAQ usando sistema híbrido (embeddings + GPT fallback)
        const relevantFAQItems = await findRelevantFAQItems(userMessage);

        if (!conversationHistory[userId]) {
            conversationHistory[userId] = [{ role: "system", content: getSystemPrompt() }];
        }
        
        let contextualPrompt = `PERGUNTA DO USUÁRIO: "${userMessage}"\n\n`;

        // Detectar tipo de pergunta usando GPT
        const questionType = await detectQuestionTypeGPT(userMessage);

        // Se for pergunta nutricional, adicionar o prompt especializado
        if (questionType === 'nutricao') {
            contextualPrompt += "## PROTOCOLO DE NUTRIÇÃO:\n";
            contextualPrompt += nutritionPrompt + "\n\n";
            contextualPrompt += "Use o protocolo acima para responder de forma direta, personalizada e baseada em evidências científicas.\n\n";
        }

        // Para perguntas gerais, usar FAQ geral
        if (relevantFAQItems.length > 0) {
            contextualPrompt += "INFORMAÇÕES RELEVANTES DA BASE DE CONHECIMENTO GERAL:\n";
            relevantFAQItems.forEach((item, index) => {
                contextualPrompt += `${index + 1}. ${item.pergunta} → ${item.resposta}\n`;
            });
            contextualPrompt += "\nUse essas informações para responder de forma natural e adaptada à pergunta.\n";
        }
        
        // Verificar se é uma solicitação de agendamento usando GPT
        if (await isAgendamentoRequestGPT(userMessage)) {
        // Agendamento geral
            return `Fico feliz que queira agendar conosco! Nossa equipe está pronta para cuidar bem de você.

Vou te conectar direto com eles para conversarmos sobre sua consulta:

👆 *Conversar sobre agendamento*: ${AGENDAMENTO_WHATSAPP_LINK}

Eles vão esclarecer tudo sobre horários, valores e tipos de atendimento. Enquanto isso, tem alguma curiosidade sobre nossos tratamentos?`;
        }
        
        contextualPrompt += "\nSeja natural, acolhedor e conversacional. NUNCA diga para 'falar/procurar/conversar com a equipe médica' - eles já estão no grupo. Para perguntas da clínica, seja carinhoso e útil, sempre terminando com uma pergunta para incentivar mais diálogo. Se não for sobre nutrição/clínica, responda apenas 'NAO_RESPONDER'. Use expressões humanas e termine sempre convidando para mais perguntas.";
        
        conversationHistory[userId].push({ role: "user", content: contextualPrompt });

        // Manter mais contexto: últimas 20 mensagens (10 interações usuário + bot)
        if (conversationHistory[userId].length > 21) {
            conversationHistory[userId] = [
                conversationHistory[userId][0], // System prompt
                ...conversationHistory[userId].slice(-20) // Últimas 20 mensagens
            ];
        }

        // Log para mostrar contexto sendo usado
        if (shouldLog('DEBUG')) {
            const historyCount = conversationHistory[userId].length - 1; // -1 para não contar system prompt
            console.log(`📚 Usando ${historyCount} mensagens do histórico para contexto`);
            if (historyCount > 2) {
                console.log(`💬 Bot tem contexto das últimas ${Math.floor(historyCount / 2)} interações`);
            }
        }

        const completion = await callOpenAIWithCircuitBreaker(
            async () => await openai.chat.completions.create({
                model: "gpt-4o-mini-2024-07-18",
                messages: conversationHistory[userId],
                max_tokens: 600,
                temperature: 0.5,
            }),
            'mainResponse'
        );
        if (!completion?.choices?.[0]?.message?.content) {
            throw new Error('Resposta inválida da OpenAI');
        }
                 
        const assistantResponse = completion.choices[0].message.content.trim();
        
        if (!assistantResponse || assistantResponse === "NAO_RESPONDER") {
            conversationHistory[userId].pop();
            console.log(`❌ GPT determinou que não deve responder`);
            return null;
        }
        
        // Se a resposta for muito vaga ou indicar que não sabe, direcionar para atendimento
        if (assistantResponse.toLowerCase().includes('não sei') ||
            assistantResponse.toLowerCase().includes('nao sei') ||
            assistantResponse.toLowerCase().includes('não tenho essa informação') ||
            assistantResponse.toLowerCase().includes('nao tenho essa informacao') ||
            assistantResponse.toLowerCase().includes('não posso') ||
            assistantResponse.toLowerCase().includes('nao posso')) {

            return `Olha, para essa pergunta específica é melhor eu te conectar direto com nossa equipe, que tem todas as informações detalhadas:

👆 *Conversar com a equipe*: ${AGENDAMENTO_WHATSAPP_LINK}

Eles vão te explicar certinho tudo o que você precisa saber!`;
        }
        
        conversationHistory[userId].push({ role: "assistant", content: assistantResponse });
        
        return assistantResponse;
    } catch (error) {
        console.error("Erro GPT:", error.message);
        return null;
    }
}

function getTypingDelay(messageLength) {
    const typingSpeed = Math.floor(Math.random() * 20) + 40;
    const baseDelay = (messageLength / typingSpeed) * 1000;

    const randomFactor = (Math.random() * 0.6) + 0.7;
    const finalDelay = baseDelay * randomFactor;

    return Math.min(Math.max(finalDelay, 1000), 6000);
}

// 💬 SISTEMA DE MENSAGENS FRAGMENTADAS PARA HUMANIZAÇÃO
function breakMessageIntoFragments(message) {
    // Quebrar a mensagem em fragmentos naturais
    // Prioridade: quebra de linha > ponto final > vírgula (se fragmento >= 30 chars)

    const fragments = [];

    // PRIMEIRO: Quebrar por linhas vazias (parágrafos)
    const paragraphs = message.split('\n\n').filter(p => p.trim().length > 0);

    for (const paragraph of paragraphs) {
        // SEGUNDO: Quebrar por quebras de linha simples
        const lines = paragraph.split('\n').filter(l => l.trim().length > 0);

        for (const line of lines) {
            // TERCEIRO: Quebrar por pontos finais (mas manter ? e !)
            const sentences = line.split(/([.!?]+\s+)/).filter(s => s.trim().length > 0);

            let currentFragment = '';
            for (const sentence of sentences) {
                currentFragment += sentence;

                // Se termina com ponto, exclamação ou interrogação, é um fragmento
                if (/[.!?]+\s*$/.test(currentFragment.trim())) {
                    fragments.push(currentFragment.trim());
                    currentFragment = '';
                }
            }

            // Adicionar resto se houver
            if (currentFragment.trim().length > 0) {
                fragments.push(currentFragment.trim());
            }
        }
    }

    // Se não conseguiu quebrar bem, retornar mensagem inteira
    if (fragments.length === 0) {
        fragments.push(message);
    }

    // Limitar a 5 fragmentos para não ficar muito fragmentado
    if (fragments.length > 5) {
        // Combinar fragmentos pequenos
        const consolidated = [];
        let current = '';

        for (const fragment of fragments) {
            if (current.length + fragment.length < 200 && consolidated.length < 4) {
                current += (current.length > 0 ? ' ' : '') + fragment;
            } else {
                if (current.length > 0) {
                    consolidated.push(current);
                }
                current = fragment;
            }
        }

        if (current.length > 0) {
            consolidated.push(current);
        }

        return consolidated.slice(0, 5); // Máximo 5 fragmentos
    }

    return fragments;
}

// 💬 ENVIAR MENSAGENS FRAGMENTADAS COM PAUSAS NATURAIS
async function sendFragmentedMessage(chatId, message, sock, quotedMessage = null) {
    try {
        const fragments = breakMessageIntoFragments(message);

        if (shouldLog('DEBUG')) {
            console.log(`💬 Enviando ${fragments.length} fragmentos`);
        }

        // Se for apenas 1 fragmento, enviar direto sem fragmentação
        if (fragments.length === 1) {
            await sock.sendPresenceUpdate("composing", chatId);
            const typingTime = getTypingDelay(message.length);
            await new Promise(resolve => setTimeout(resolve, typingTime));
            await sock.sendPresenceUpdate("paused", chatId);
            await sock.sendMessage(chatId, { text: message }, quotedMessage ? { quoted: quotedMessage } : {});
            return;
        }

        // Enviar fragmentos com pausas
        for (let i = 0; i < fragments.length; i++) {
            const fragment = fragments[i];
            const isLast = i === fragments.length - 1;

            // Mostrar "digitando..."
            await sock.sendPresenceUpdate("composing", chatId);

            // Calcular pausa baseada no tamanho do fragmento
            const pauseTime = getTypingDelay(fragment.length);
            await new Promise(resolve => setTimeout(resolve, pauseTime));

            // Parar de mostrar "digitando" e enviar fragmento
            await sock.sendPresenceUpdate("paused", chatId);

            // Enviar fragmento (só quote no último)
            await sock.sendMessage(
                chatId,
                { text: fragment },
                (isLast && quotedMessage) ? { quoted: quotedMessage } : {}
            );

            if (shouldLog('DEBUG')) {
                console.log(`💬 Fragmento ${i + 1}/${fragments.length} enviado`);
            }

            // Pausa pequena entre fragmentos (0.5-1.5s)
            if (!isLast) {
                const betweenPause = Math.floor(Math.random() * 1000) + 500;
                await new Promise(resolve => setTimeout(resolve, betweenPause));
            }
        }

        if (shouldLog('INFO')) {
            console.log(`✅ Mensagem fragmentada enviada (${fragments.length} partes)`);
        }

    } catch (error) {
        console.error('❌ Erro ao enviar mensagem fragmentada:', error);
        // Fallback: tentar enviar tudo de uma vez
        try {
            await sock.sendMessage(chatId, { text: message }, quotedMessage ? { quoted: quotedMessage } : {});
        } catch (fallbackError) {
            console.error('❌ Erro no fallback de envio:', fallbackError);
        }
    }
}

let sockInstance = null;

async function startBot() {
    await loadAndPrepareFAQ();

    const { state, saveCreds } = await useMultiFileAuthState("auth_baileys");
    const { version, isLatest } = await fetchLatestBaileysVersion();
    if (shouldLog('INFO')) console.log(`Usando Baileys v${version.join('.')}`);

    sockInstance = makeWASocket({
        version,
        printQRInTerminal: true,
        auth: state,
        logger: pino({ level: "silent" }),
        shouldIgnoreJid: jid => jid && jid.includes("broadcast"),
        options: {
            logger: pino({ level: "silent" })
        }
    });

    sockInstance.ev.on("connection.update", async (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
            console.log("📱 QR CODE RECEBIDO");
            qrcode.generate(qr, { small: true });
        }
        if (connection === "close") {
            const statusCode = (lastDisconnect.error instanceof Boom) ? lastDisconnect.error.output.statusCode : 500;
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
            console.error(`❌ Conexão fechada: ${statusCode}`);
            if (shouldReconnect) {
                console.log(`🔄 Reconectando em 30s...`);
                setTimeout(() => startBot(), 30000);
            } else {
                console.error(`❌ Usuário deslogado`);
            }
        }
        if (connection === "open") {
            console.log("✅ BOT ONLINE!");
        }
    });

    sockInstance.ev.on("creds.update", saveCreds);

    sockInstance.ev.on("messages.upsert", async ({ messages }) => {
        // 🚨 PROTEÇÃO ULTRA-RÁPIDA: Ignorar grupos IMEDIATAMENTE (antes de qualquer processamento)
        let processedCount = 0;
        let groupsIgnored = 0;
        let oldMessagesIgnored = 0;
        const MAX_MESSAGES_TO_PROCESS = 20; // Processar no máximo 20 mensagens por batch

        for (const m of messages) {
          try {
            if (!m.message) continue;

            const chatId = m.key.remoteJid;

            // 🚀 PRIMEIRO: Ignorar GRUPOS imediatamente (sem processar nada)
            const isPrivate = isPrivateChat(chatId);
            if (!isPrivate) {
                groupsIgnored++;
                continue; // PULA GRUPOS SEM PROCESSAR
            }

            // 🚀 SEGUNDO: Ignorar mensagens do próprio bot
            if (m.key.fromMe) {
                continue;
            }

            // 🚀 TERCEIRO: Ignorar mensagens antigas (sem processar conteúdo)
            const messageTimestamp = m.messageTimestamp ? m.messageTimestamp * 1000 : Date.now();
            if (messageTimestamp < BOT_START_TIME) {
                oldMessagesIgnored++;

                // Mostrar progresso a cada 100 mensagens ignoradas
                if (oldMessagesIgnored % 100 === 0) {
                    console.log(`⏳ Ignorando mensagens antigas... ${oldMessagesIgnored} ignoradas até agora`);
                }

                continue; // PULA MENSAGENS ANTIGAS
            }

            // 🚀 QUARTO: Limitar processamento por batch (evitar sobrecarga)
            processedCount++;
            if (processedCount > MAX_MESSAGES_TO_PROCESS) {
                console.log(`⚠️ LIMITE DE BATCH: Processadas ${processedCount} mensagens. Próximas serão processadas no próximo batch.`);
                break;
            }

            // 🚀 AGORA SIM: Processar mensagem (apenas se for privada, nova e dentro do limite)
            const messageType = Object.keys(m.message)[0];
            let textMessage = "";

            if (messageType === "conversation") {
                textMessage = m.message.conversation;
            } else if (messageType === "extendedTextMessage") {
                textMessage = m.message.extendedTextMessage.text;
            } else if (messageType === "imageMessage") {
                // Pega apenas a legenda da foto, ignora a imagem
                textMessage = m.message.imageMessage.caption || "";
            }

            if (!textMessage || !textMessage.trim()) continue;

            // EM CHATS PRIVADOS: ignorar apenas números totalmente bloqueados
            if (FULLY_BLOCKED_NUMBERS.includes(chatId)) {
                if (shouldLog('WARN')) console.log(`❌ Número bloqueado: ${chatId}`);
                continue;
            }

            // Ignorar mensagens do operador
            if (chatId === HUMAN_OPERATOR_NUMBER) {
                if (shouldLog('DEBUG')) console.log(`❌ Operador ignorado`);
                continue;
            }

            const userMessage = textMessage.trim();
            if (!userMessage) continue;

            if (shouldLog('INFO')) console.log(`📩 ${chatId}: ${userMessage}`);

            // Adicionar mensagem à fila com timer de 20 segundos
            // O sistema irá automaticamente verificar relevância e processar
            queueMessage(chatId, userMessage, chatId, m, sockInstance);

          } catch (error) {
            console.error(`❌ Erro geral: ${error.message}`);
          }
        }
    });
}

// Manter o processo ativo e evitar sleep no Render
setInterval(() => {
    if (shouldLog('DEBUG')) console.log(`🏥 Bot ativo - ${new Date().toLocaleTimeString()}`);

    // 📊 RELATÓRIO DE MÉTRICAS DO CIRCUIT BREAKER
    const metrics = openaiCircuitBreaker.getMetrics();
    if (shouldLog('INFO') && metrics.totalRequests > 0) {
        console.log(`📊 Circuit Breaker - Estado: ${metrics.state} | Sucesso: ${metrics.successRate} | Total: ${metrics.totalRequests}`);
    }

    // 📊 RELATÓRIO DE MÉTRICAS DO VECTOR STORE
    const vectorMetrics = vectorStore.getMetrics();
    if (shouldLog('INFO') && vectorMetrics.totalSearches > 0) {
        console.log(`🧠 Vector Store - Buscas: ${vectorMetrics.totalSearches} | Taxa sucesso: ${vectorMetrics.successRate} | Tempo médio: ${vectorMetrics.avgSearchTime}`);
        console.log(`💰 Economia total: ${vectorMetrics.totalCostSaved} | Tempo economizado: ${vectorMetrics.totalTimeSaved}`);
    }

    // Fazer ping para si mesmo para evitar sleep (apenas se estiver no Render)
    if (process.env.RENDER) {
        const https = require('https');
        const url = `https://${process.env.RENDER_EXTERNAL_HOSTNAME || 'seu-app.onrender.com'}/health`;

        https.get(url, (res) => {
            if (shouldLog('DEBUG')) console.log(`🔄 Self-ping: ${res.statusCode}`);
        }).on('error', (err) => {
            console.error(`❌ Self-ping erro: ${err.message}`);
        });
    }
}, 840000); // A cada 14 minutos (antes dos 15 min de timeout)

console.log("🚀 INICIANDO BOT CLÍNICA PAULO GODOI...");
if (shouldLog('INFO')) {
    console.log(`⏰ Bot: ${new Date(BOT_START_TIME).toLocaleString()}`);
    console.log(`🔒 Grupos: ${ALLOW_GROUPS ? 'LIBERADO' : 'BLOQUEADO'}`);
    console.log(`📋 Bloqueados grupos: ${GROUP_BLOCKED_NUMBERS.length}`);
    console.log(`🚫 Bloqueados total: ${FULLY_BLOCKED_NUMBERS.length}`);
}

startBot().catch(err => {
    console.error("Erro ao iniciar:", err);
    setTimeout(() => startBot(), 10000);
});

process.on("uncaughtException", (err) => {
    console.error("Erro não tratado (uncaughtException):\n", err);
});

process.on("unhandledRejection", (reason, promise) => {
    console.error("Rejeição não tratada (unhandledRejection):\nPromise:", promise, "\nReason:", reason);
});
