// 🧪 TESTE RÁPIDO DO VECTOR STORE
// Execute: node test_vector_store.js

const VectorStore = require("./vector_store");
const fs = require("fs-extra");
const dotenv = require("dotenv");

dotenv.config();

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const FAQ_FILE_PATH = "faq_nutricao.json";

async function testVectorStore() {
    console.log("🧪 INICIANDO TESTE DO VECTOR STORE\n");

    // 1. Criar instância
    console.log("1️⃣ Criando instância do Vector Store...");
    const vectorStore = new VectorStore(OPENAI_API_KEY, {
        embeddingsFile: "faq_embeddings_test.json",
        model: "text-embedding-3-small",
        shouldLog: (level) => true
    });
    console.log("✅ Instância criada\n");

    // 2. Carregar FAQ
    console.log("2️⃣ Carregando FAQ...");
    let faqData = [];
    try {
        const faqContentRaw = await fs.readFile(FAQ_FILE_PATH, "utf8");
        faqData = JSON.parse(faqContentRaw);
        console.log(`✅ FAQ carregado: ${faqData.length} itens\n`);
    } catch (error) {
        console.error("❌ Erro ao carregar FAQ:", error.message);
        console.log("\n⚠️ Criando FAQ de teste...");
        faqData = [
            {
                pergunta: "Como posso emagrecer de forma saudável?",
                resposta: "Para emagrecer de forma saudável, é importante combinar alimentação balanceada com exercícios físicos regulares."
            },
            {
                pergunta: "Qual a diferença entre nutricionista e nutrólogo?",
                resposta: "O nutricionista é formado em Nutrição e cuida da alimentação. O nutrólogo é médico especializado em nutrição."
            },
            {
                pergunta: "Quanto custa a consulta?",
                resposta: "Os valores variam conforme o tipo de consulta. Entre em contato para mais informações."
            }
        ];
        console.log(`✅ FAQ de teste criado: ${faqData.length} itens\n`);
    }

    // 3. Construir vector store
    console.log("3️⃣ Construindo Vector Store (gerando embeddings)...");
    const buildSuccess = await vectorStore.buildFromFAQ(faqData);
    if (buildSuccess) {
        console.log("✅ Vector Store construído com sucesso!\n");
    } else {
        console.error("❌ Falha ao construir Vector Store\n");
        return;
    }

    // 4. Testar buscas
    console.log("4️⃣ Testando buscas...\n");

    const testQueries = [
        "quero perder peso",
        "diferença entre nutri e médico",
        "valor da consulta",
        "posso comer banana?" // Não deve achar nada
    ];

    for (const query of testQueries) {
        console.log(`🔍 Buscando: "${query}"`);
        const startTime = Date.now();

        try {
            const results = await vectorStore.search(query, 3, 0.4);
            const searchTime = Date.now() - startTime;

            if (results && results.length > 0) {
                console.log(`✅ ${results.length} resultados em ${searchTime}ms:`);
                results.forEach((r, i) => {
                    console.log(`   ${i + 1}. [${(r.similarity * 100).toFixed(1)}%] ${r.pergunta.substring(0, 60)}...`);
                });
            } else {
                console.log(`⚠️ Nenhum resultado encontrado (em ${searchTime}ms)`);
            }
        } catch (error) {
            console.error(`❌ Erro na busca:`, error.message);
        }
        console.log("");
    }

    // 5. Mostrar estatísticas
    console.log("5️⃣ Estatísticas do Vector Store:\n");
    const stats = vectorStore.getMetrics();
    console.log(JSON.stringify(stats, null, 2));
    console.log("");

    // 6. Limpar arquivo de teste
    console.log("6️⃣ Limpando arquivos de teste...");
    try {
        await fs.remove("faq_embeddings_test.json");
        console.log("✅ Arquivo de teste removido\n");
    } catch (error) {
        console.log("⚠️ Não foi possível remover arquivo de teste\n");
    }

    console.log("🎉 TESTE CONCLUÍDO COM SUCESSO!");
    console.log("\n📊 Resumo:");
    console.log(`   • Embeddings gerados: ${stats.totalEmbeddings}`);
    console.log(`   • Buscas realizadas: ${stats.totalSearches}`);
    console.log(`   • Taxa de sucesso: ${stats.successRate}`);
    console.log(`   • Tempo médio: ${stats.avgSearchTime}`);
    console.log(`   • Economia total: ${stats.totalCostSaved}`);
}

// Executar teste
testVectorStore().catch(error => {
    console.error("❌ ERRO NO TESTE:", error);
    process.exit(1);
});
