# Arquitetura de Embeddings e Vector Store

Sistema híbrido de busca semântica no FAQ que utiliza embeddings vetoriais como método principal e fallback via GPT apenas quando necessário.

## Ganhos de Performance e Custo

- **Latência:** 10–50 ms com busca vetorial contra 500–2000 ms em chamadas diretas ao LLM (~40x mais rápido).
- **Custo:** ~$0.00002 por busca contra ~$0.00225 via GPT (~100x mais econômico).
- **Resiliência:** menor dependência de chamadas completas ao LLM, com degradação graciosa em caso de falha.

## Fluxo de Execução

### 1. Primeira inicialização
O serviço carrega o arquivo de FAQ, gera os embeddings em lotes (`text-embedding-3-small`, 1536 dimensões) e persiste o índice em `faq_embeddings.json`.

### 2. Inicializações seguintes
Os vetores são carregados diretamente do arquivo `faq_embeddings.json` em menos de 1 segundo, sem novas chamadas à API.

### 3. Pipeline de busca
1. **Cache em memória:** retorna imediatamente caso a pergunta já tenha sido processada.
2. **Busca vetorial (Vector Store):** gera o embedding da consulta, calcula a similaridade de cosseno contra a base e retorna os `topK` itens acima do threshold configurado (padrão `0.4`).
3. **Fallback GPT:** acionado apenas quando a busca vetorial não retorna candidatos suficientes ou ocorre erro na geração do embedding.
4. **Fallback léxico:** comparação direta por similaridade de strings caso o LLM também esteja indisponível.

## Componentes

- `vector_store.js`: geração de embeddings, cálculo de similaridade de cosseno, persistência em cache local e coleta de métricas.
- `test_vector_store.js`: script de validação do índice e das consultas semânticas.
- `faq_embeddings.json`: cache gerado automaticamente em tempo de execução (ignorado no Git).

## Métricas (`/metrics`)

O endpoint `/metrics` expõe estatísticas em tempo real do Vector Store:

```json
{
  "vectorStore": {
    "totalEmbeddings": 150,
    "model": "text-embedding-3-small",
    "vectorDimension": 1536,
    "totalSearches": 1523,
    "vectorSearches": 1498,
    "gptFallbacks": 25,
    "successRate": "98.4%",
    "avgSearchTime": "23ms",
    "totalTimeSaved": "1456.2s",
    "totalCostSaved": "$3.34",
    "estimatedMonthlySavings": "$65.88/mês"
  }
}
```

## Manutenção

### Reconstruir o índice de embeddings
Quando o FAQ for alterado, remova `faq_embeddings.json` e reinicie o serviço, ou chame:

```javascript
await vectorStore.rebuild(faqData);
```

### Ajuste do threshold de similaridade
O parâmetro `minSimilarity` em `vectorStore.search(query, topK, minSimilarity)` controla a precisão da recuperação:

- `0.6`: mais restritivo, prioriza precisão.
- `0.4`: valor padrão equilibrado.
- `0.3`: mais permissivo, prioriza cobertura.

## Comparativo: GPT Direto vs. Embeddings

| Aspecto | GPT Direto | Embeddings + Fallback |
| :--- | :--- | :--- |
| Latência média | 500–2000 ms | 10–50 ms |
| Custo por consulta | ~$0.00225 | ~$0.00002 |
| Setup inicial | Nenhum | ~30s (única vez) |
| Dependência de API | Total | Parcial (cache local + fallback) |
| Escalabilidade | Degrada com FAQ extenso | Alta |

## Troubleshooting

- **Vector store vazio:** verifique se `faq_nutricao.json` está presente e acessível no diretório de execução.
- **Fallback GPT frequente:** reduza o threshold de similaridade (ex.: `0.35`) ou amplie a cobertura de perguntas no FAQ.
- **Erro ao gerar embedding:** valide a variável `OPENAI_API_KEY` e os limites de taxa da conta OpenAI; o fallback entra automaticamente em ação.
