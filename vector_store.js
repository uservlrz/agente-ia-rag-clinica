const fs = require("fs-extra");
const { OpenAI } = require("openai");

class VectorStore {
    constructor(openaiApiKey, options = {}) {
        this.openai = new OpenAI({ apiKey: openaiApiKey });
        this.embeddings = [];
        this.embeddingsFile = options.embeddingsFile || "faq_embeddings.json";
        this.model = options.model || "text-embedding-3-small";
        this.shouldLog = options.shouldLog || (() => true);

        this.metrics = {
            totalSearches: 0,
            vectorSearches: 0,
            gptFallbacks: 0,
            totalTimeSaved: 0,
            totalCostSaved: 0,
            avgSearchTime: 0,
            vectorSearchTimes: []
        };
    }

    cosineSimilarity(vecA, vecB) {
        if (vecA.length !== vecB.length) {
            throw new Error("Vetores devem ter o mesmo tamanho");
        }

        let dotProduct = 0;
        let normA = 0;
        let normB = 0;

        for (let i = 0; i < vecA.length; i++) {
            dotProduct += vecA[i] * vecB[i];
            normA += vecA[i] * vecA[i];
            normB += vecB[i] * vecB[i];
        }

        normA = Math.sqrt(normA);
        normB = Math.sqrt(normB);

        if (normA === 0 || normB === 0) {
            return 0;
        }

        return dotProduct / (normA * normB);
    }

    async loadEmbeddings() {
        try {
            if (await fs.pathExists(this.embeddingsFile)) {
                const data = await fs.readFile(this.embeddingsFile, "utf8");
                this.embeddings = JSON.parse(data);
                if (this.shouldLog('INFO')) {
                    console.log(`[INFO] Vector Store: ${this.embeddings.length} embeddings carregados do cache`);
                }
                return true;
            }
            return false;
        } catch (error) {
            console.error("[ERROR] Erro ao carregar embeddings:", error.message);
            return false;
        }
    }

    async saveEmbeddings() {
        try {
            await fs.writeFile(
                this.embeddingsFile,
                JSON.stringify(this.embeddings, null, 2),
                "utf8"
            );
            if (this.shouldLog('INFO')) {
                console.log(`[INFO] Vector Store: ${this.embeddings.length} embeddings salvos em cache`);
            }
            return true;
        } catch (error) {
            console.error("[ERROR] Erro ao salvar embeddings:", error.message);
            return false;
        }
    }

    async generateEmbedding(text) {
        try {
            const response = await this.openai.embeddings.create({
                model: this.model,
                input: text,
            });

            return response.data[0].embedding;
        } catch (error) {
            console.error("[ERROR] Erro ao gerar embedding:", error.message);
            throw error;
        }
    }

    async buildFromFAQ(faqData, force = false) {
        try {
            if (!force && await this.loadEmbeddings()) {
                if (this.embeddings.length === faqData.length) {
                    if (this.shouldLog('INFO')) {
                        console.log("[INFO] Vector Store ja construido e atualizado");
                    }
                    return true;
                }
                if (this.shouldLog('WARN')) {
                    console.log(`[WARN] FAQ alterado (${faqData.length} itens vs ${this.embeddings.length} embeddings). Reconstruindo...`);
                }
            }

            if (this.shouldLog('INFO')) {
                console.log(`[INFO] Construindo vector store para ${faqData.length} itens do FAQ...`);
            }

            this.embeddings = [];
            const batchSize = 10;
            const startTime = Date.now();

            for (let i = 0; i < faqData.length; i += batchSize) {
                const batch = faqData.slice(i, Math.min(i + batchSize, faqData.length));

                if (this.shouldLog('INFO')) {
                    const progress = Math.floor((i / faqData.length) * 100);
                    console.log(`[INFO] Vector Store: ${progress}% (${i}/${faqData.length})`);
                }

                const batchPromises = batch.map(async (item, batchIndex) => {
                    const globalIndex = i + batchIndex;
                    try {
                        const embedding = await this.generateEmbedding(item.pergunta);
                        return {
                            id: globalIndex,
                            pergunta: item.pergunta,
                            resposta: item.resposta,
                            embedding: embedding
                        };
                    } catch (error) {
                        console.error(`[ERROR] Erro no item ${globalIndex}:`, error.message);
                        return null;
                    }
                });

                const batchResults = await Promise.all(batchPromises);
                this.embeddings.push(...batchResults.filter(item => item !== null));

                if (i + batchSize < faqData.length) {
                    await new Promise(resolve => setTimeout(resolve, 500));
                }
            }

            const buildTime = Date.now() - startTime;
            await this.saveEmbeddings();

            if (this.shouldLog('INFO')) {
                console.log(`[INFO] Vector Store construido em ${(buildTime / 1000).toFixed(1)}s (custo estimado: $${(faqData.length * 0.00002).toFixed(4)})`);
            }

            return true;
        } catch (error) {
            console.error("[ERROR] Erro ao construir vector store:", error.message);
            return false;
        }
    }

    async search(query, topK = 3, minSimilarity = 0.4) {
        try {
            this.metrics.totalSearches++;
            const searchStart = Date.now();

            if (this.embeddings.length === 0) {
                console.error("[ERROR] Vector store vazio, acionando fallback");
                this.metrics.gptFallbacks++;
                return null;
            }

            const queryEmbedding = await this.generateEmbedding(query);

            const similarities = this.embeddings.map(item => ({
                ...item,
                similarity: this.cosineSimilarity(queryEmbedding, item.embedding)
            }));

            const results = similarities
                .filter(item => item.similarity >= minSimilarity)
                .sort((a, b) => b.similarity - a.similarity)
                .slice(0, topK);

            const searchTime = Date.now() - searchStart;

            this.metrics.vectorSearches++;
            this.metrics.vectorSearchTimes.push(searchTime);

            // Referencia de baseline: ~1000ms e $0.00225 por chamada direta ao GPT
            const timeSaved = Math.max(0, 1000 - searchTime);
            const costSaved = 0.00225 - 0.00002;

            this.metrics.totalTimeSaved += timeSaved;
            this.metrics.totalCostSaved += costSaved;

            if (this.metrics.vectorSearchTimes.length > 100) {
                this.metrics.vectorSearchTimes.shift();
            }
            this.metrics.avgSearchTime =
                this.metrics.vectorSearchTimes.reduce((a, b) => a + b, 0) /
                this.metrics.vectorSearchTimes.length;

            if (this.shouldLog('DEBUG')) {
                console.log(`[DEBUG] Vector Search: ${searchTime}ms | Economia acumulada: $${this.metrics.totalCostSaved.toFixed(4)} | ${results.length} resultados`);
                results.forEach((r, i) => {
                    console.log(`  ${i + 1}. [${(r.similarity * 100).toFixed(1)}%] ${r.pergunta.substring(0, 60)}...`);
                });
            }

            return results.map(({ id, pergunta, resposta, similarity }) => ({
                pergunta,
                resposta,
                similarity
            }));

        } catch (error) {
            console.error("[ERROR] Erro ao buscar no vector store:", error.message);
            this.metrics.gptFallbacks++;
            return null;
        }
    }

    getStats() {
        const successRate = this.metrics.totalSearches > 0
            ? ((this.metrics.vectorSearches / this.metrics.totalSearches) * 100).toFixed(1)
            : '0';

        return {
            totalEmbeddings: this.embeddings.length,
            model: this.model,
            embeddingsFile: this.embeddingsFile,
            vectorDimension: this.embeddings.length > 0 ? this.embeddings[0].embedding.length : 0,
            totalSearches: this.metrics.totalSearches,
            vectorSearches: this.metrics.vectorSearches,
            gptFallbacks: this.metrics.gptFallbacks,
            successRate: `${successRate}%`,
            avgSearchTime: `${this.metrics.avgSearchTime.toFixed(0)}ms`,
            totalTimeSaved: `${(this.metrics.totalTimeSaved / 1000).toFixed(1)}s`,
            totalCostSaved: `$${this.metrics.totalCostSaved.toFixed(4)}`,
            estimatedMonthlySavings: `$${(this.metrics.totalCostSaved / this.metrics.totalSearches * 30000 || 0).toFixed(2)}/mes`
        };
    }

    getMetrics() {
        return {
            ...this.getStats(),
            lastSearchTimes: this.metrics.vectorSearchTimes.slice(-10)
        };
    }

    clear() {
        this.embeddings = [];
        if (this.shouldLog('DEBUG')) {
            console.log("[DEBUG] Vector Store limpo");
        }
    }

    async rebuild(faqData) {
        if (this.shouldLog('INFO')) {
            console.log("[INFO] Iniciando rebuild do vector store...");
        }
        this.clear();
        return await this.buildFromFAQ(faqData, true);
    }
}

module.exports = VectorStore;
