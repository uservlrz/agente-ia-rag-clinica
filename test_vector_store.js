const VectorStore = require("./vector_store");
const fs = require("fs-extra");
const dotenv = require("dotenv");

dotenv.config();

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const FAQ_FILE_PATH = "faq_nutricao.json";

async function testVectorStore() {
    console.log("Iniciando teste do Vector Store\n");

    const vectorStore = new VectorStore(OPENAI_API_KEY, {
        embeddingsFile: "faq_embeddings_test.json",
        model: "text-embedding-3-small",
        shouldLog: () => true
    });

    let faqData = [];
    try {
        const faqContentRaw = await fs.readFile(FAQ_FILE_PATH, "utf8");
        faqData = JSON.parse(faqContentRaw);
        console.log(`FAQ carregado: ${faqData.length} itens\n`);
    } catch (error) {
        console.warn(`FAQ nao encontrado (${error.message}). Usando base de exemplo...`);
        faqData = [
            {
                pergunta: "Como posso emagrecer de forma saudavel?",
                resposta: "Para emagrecer de forma saudavel, e importante combinar alimentacao balanceada com exercicios fisicos regulares."
            },
            {
                pergunta: "Qual a diferenca entre nutricionista e nutrologo?",
                resposta: "O nutricionista e formado em Nutricao e cuida da alimentacao. O nutrologo e medico especializado em nutricao."
            },
            {
                pergunta: "Quanto custa a consulta?",
                resposta: "Os valores variam conforme o tipo de consulta. Entre em contato para mais informacoes."
            }
        ];
    }

    const buildSuccess = await vectorStore.buildFromFAQ(faqData);
    if (!buildSuccess) {
        console.error("Falha ao construir Vector Store");
        return;
    }

    const testQueries = [
        "quero perder peso",
        "diferenca entre nutri e medico",
        "valor da consulta",
        "posso comer banana?"
    ];

    for (const query of testQueries) {
        console.log(`Buscando: "${query}"`);
        const startTime = Date.now();

        try {
            const results = await vectorStore.search(query, 3, 0.4);
            const searchTime = Date.now() - startTime;

            if (results && results.length > 0) {
                console.log(`${results.length} resultados em ${searchTime}ms:`);
                results.forEach((r, i) => {
                    console.log(`  ${i + 1}. [${(r.similarity * 100).toFixed(1)}%] ${r.pergunta.substring(0, 60)}...`);
                });
            } else {
                console.log(`Nenhum resultado encontrado (${searchTime}ms)`);
            }
        } catch (error) {
            console.error("Erro na busca:", error.message);
        }
        console.log("");
    }

    const stats = vectorStore.getMetrics();
    console.log("Metricas:\n", JSON.stringify(stats, null, 2), "\n");

    try {
        await fs.remove("faq_embeddings_test.json");
    } catch (error) {
        console.warn("Nao foi possivel remover arquivo temporario de teste");
    }

    console.log("Teste concluido.");
}

testVectorStore().catch(error => {
    console.error("Erro no teste:", error);
    process.exit(1);
});
