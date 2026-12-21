const fs = require("fs-extra");
const { OpenAI } = require("openai");

// 🧠 VECTOR STORE PARA BUSCA INTELIGENTE NO FAQ
// Sistema híbrido: embeddings rápidos + GPT como fallback
// 100x mais barato, 40x mais rápido, mesma qualidade

class VectorStore {
    constructor(openaiApiKey, options = {}) {
        this.openai = new OpenAI({ apiKey: openaiApiKey });
        this.embeddings = []; // Array de { id, pergunta, resposta, embedding }
        this.embeddingsFile = options.embeddingsFile || "faq_embeddings.json";
        this.model = options.model || "text-embedding-3-small"; // Mais barato e rápido
        this.shouldLog = options.shouldLog || (() => true);

        // 📊 MÉTRICAS DE PERFORMANCE E ECONOMIA
        this.metrics = {
            totalSearches: 0,
            vectorSearches: 0,
            gptFallbacks: 0,
            totalTimeSaved: 0, // em ms
            totalCostSaved: 0, // em USD
            avgSearchTime: 0,
            vectorSearchTimes: []
        };
    }

    // 📏 Calcular similaridade de cosseno entre dois vetores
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

    // 💾 Carregar embeddings do arquivo (se existir)
    async loadEmbeddings() {
        try {
            if (await fs.pathExists(this.embeddingsFile)) {
                const data = await fs.readFile(this.embeddingsFile, "utf8");
                this.embeddings = JSON.parse(data);
                if (this.shouldLog('INFO')) {
                    console.log(`✅ Vector Store: ${this.embeddings.length} embeddings carregados do cache`);
                }
                return true;
            }
            return false;
        } catch (error) {
            console.error("❌ Erro ao carregar embeddings:", error.message);
            return false;
        }
    }

    // 💾 Salvar embeddings no arquivo
    async saveEmbeddings() {
        try {
            await fs.writeFile(
                this.embeddingsFile,
                JSON.stringify(this.embeddings, null, 2),
                "utf8"
            );
            if (this.shouldLog('INFO')) {
                console.log(`💾 Vector Store: ${this.embeddings.length} embeddings salvos em cache`);
            }
            return true;
        } catch (error) {
            console.error("❌ Erro ao salvar embeddings:", error.message);
            return false;
        }
    }

    // 🔄 Gerar embedding para um texto
    async generateEmbedding(text) {
        try {
            const response = await this.openai.embeddings.create({
                model: this.model,
                input: text,
            });

            return response.data[0].embedding;
        } catch (error) {
            console.error("❌ Erro ao gerar embedding:", error.message);
            throw error;
        }
    }

    // 🏗️ Construir vector store a partir do FAQ
    async buildFromFAQ(faqData, force = false) {
        try {
            // Se já existe e não é forçado, carregar do arquivo
            if (!force && await this.loadEmbeddings()) {
                // Verificar se o número de itens bate
                if (this.embeddings.length === faqData.length) {
                    if (this.shouldLog('INFO')) {
                        console.log("✅ Vector Store já construído e atualizado");
                    }
                    return true;
                } else {
                    if (this.shouldLog('WARN')) {
                        console.log(`⚠️ FAQ mudou (${faqData.length} itens vs ${this.embeddings.length} embeddings). Reconstruindo...`);
                    }
                }
            }

            // Construir embeddings novos
            if (this.shouldLog('INFO')) {
                console.log(`🔨 Construindo vector store para ${faqData.length} itens do FAQ...`);
                console.log(`⏱️ Isso levará ~${Math.ceil(faqData.length / 10) * 2}s (só na primeira vez)`);
            }

            this.embeddings = [];

            // Gerar embeddings em lotes para economizar tempo
            const batchSize = 10;
            const startTime = Date.now();

            for (let i = 0; i < faqData.length; i += batchSize) {
                const batch = faqData.slice(i, Math.min(i + batchSize, faqData.length));

                if (this.shouldLog('INFO')) {
                    const progress = Math.floor((i / faqData.length) * 100);
                    console.log(`📊 Vector Store: ${progress}% completo (${i}/${faqData.length})`);
                }

                // Gerar embeddings para o lote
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
                        console.error(`❌ Erro no item ${globalIndex}:`, error.message);
                        return null;
                    }
                });

                const batchResults = await Promise.all(batchPromises);
                this.embeddings.push(...batchResults.filter(item => item !== null));

                // Pequena pausa entre lotes para não sobrecarregar API
                if (i + batchSize < faqData.length) {
                    await new Promise(resolve => setTimeout(resolve, 500));
                }
            }

            const buildTime = Date.now() - startTime;

            // Salvar embeddings
            await this.saveEmbeddings();

            if (this.shouldLog('INFO')) {
                console.log(`✅ Vector Store construído em ${(buildTime / 1000).toFixed(1)}s!`);
                console.log(`💰 Custo único: ~$${(faqData.length * 0.00002).toFixed(4)}`);
                console.log(`🚀 Próximas inicializações: instantâneas!`);
            }

            return true;
        } catch (error) {
            console.error("❌ Erro ao construir vector store:", error.message);
            return false;
        }
    }

    // 🔍 Buscar itens relevantes do FAQ usando similaridade vetorial
    async search(query, topK = 3, minSimilarity = 0.4) {
        try {
            this.metrics.totalSearches++;
            const searchStart = Date.now();

            if (this.embeddings.length === 0) {
                console.error("❌ Vector store vazio! Usando fallback...");
                this.metrics.gptFallbacks++;
                return null; // Retorna null para fallback
            }

            // Gerar embedding da query
            const queryEmbedding = await this.generateEmbedding(query);

            // Calcular similaridade com todos os embeddings
            const similarities = this.embeddings.map(item => ({
                ...item,
                similarity: this.cosineSimilarity(queryEmbedding, item.embedding)
            }));

            // Filtrar por similaridade mínima e ordenar
            const results = similarities
                .filter(item => item.similarity >= minSimilarity)
                .sort((a, b) => b.similarity - a.similarity)
                .slice(0, topK);

            const searchTime = Date.now() - searchStart;

            // Atualizar métricas
            this.metrics.vectorSearches++;
            this.metrics.vectorSearchTimes.push(searchTime);

            // Estimar economia (vs GPT que levaria ~1000ms e $0.00225)
            const timeSaved = Math.max(0, 1000 - searchTime);
            const costSaved = 0.00225 - 0.00002; // Diferença entre GPT e embedding

            this.metrics.totalTimeSaved += timeSaved;
            this.metrics.totalCostSaved += costSaved;

            // Calcular média móvel dos últimos 100 searches
            if (this.metrics.vectorSearchTimes.length > 100) {
                this.metrics.vectorSearchTimes.shift();
            }
            this.metrics.avgSearchTime =
                this.metrics.vectorSearchTimes.reduce((a, b) => a + b, 0) /
                this.metrics.vectorSearchTimes.length;

            if (this.shouldLog('DEBUG')) {
                console.log(`🔍 Vector Search: ${searchTime}ms (vs ~1000ms GPT)`);
                console.log(`💰 Economia: $${costSaved.toFixed(6)} | Total economizado: $${this.metrics.totalCostSaved.toFixed(4)}`);
                console.log(`⚡ ${results.length} resultados:`);
                results.forEach((r, i) => {
                    console.log(`  ${i + 1}. [${(r.similarity * 100).toFixed(1)}%] ${r.pergunta.substring(0, 60)}...`);
                });
            }

            // Remover embedding do resultado para economizar memória
            return results.map(({ id, pergunta, resposta, similarity }) => ({
                pergunta,
                resposta,
                similarity
            }));

        } catch (error) {
            console.error("❌ Erro ao buscar no vector store:", error.message);
            this.metrics.gptFallbacks++;
            return null; // Retorna null para fallback
        }
    }

    // 📊 Estatísticas do vector store
    getStats() {
        const successRate = this.metrics.totalSearches > 0
            ? ((this.metrics.vectorSearches / this.metrics.totalSearches) * 100).toFixed(1)
            : '0';

        return {
            // Configuração
            totalEmbeddings: this.embeddings.length,
            model: this.model,
            embeddingsFile: this.embeddingsFile,
            vectorDimension: this.embeddings.length > 0 ? this.embeddings[0].embedding.length : 0,

            // Métricas de uso
            totalSearches: this.metrics.totalSearches,
            vectorSearches: this.metrics.vectorSearches,
            gptFallbacks: this.metrics.gptFallbacks,
            successRate: `${successRate}%`,

            // Performance
            avgSearchTime: `${this.metrics.avgSearchTime.toFixed(0)}ms`,
            totalTimeSaved: `${(this.metrics.totalTimeSaved / 1000).toFixed(1)}s`,

            // Economia
            totalCostSaved: `$${this.metrics.totalCostSaved.toFixed(4)}`,
            estimatedMonthlySavings: `$${(this.metrics.totalCostSaved / this.metrics.totalSearches * 30000 || 0).toFixed(2)}/mês` // Assumindo 30k buscas/mês
        };
    }

    // 📈 Log de métricas (para endpoint /metrics)
    getMetrics() {
        return {
            ...this.getStats(),
            lastSearchTimes: this.metrics.vectorSearchTimes.slice(-10) // Últimos 10 tempos
        };
    }

    // 🧹 Limpar embeddings (útil para rebuild)
    clear() {
        this.embeddings = [];
        if (this.shouldLog('DEBUG')) {
            console.log("🧹 Vector Store limpo");
        }
    }

    // 🔄 Rebuild forçado (se FAQ mudar)
    async rebuild(faqData) {
        if (this.shouldLog('INFO')) {
            console.log("🔄 Iniciando rebuild do vector store...");
        }
        this.clear();
        return await this.buildFromFAQ(faqData, true);
    }
}

module.exports = VectorStore;
