# Agente de IA Conversacional com RAG & Vector Store

![Node.js](https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![OpenAI](https://img.shields.io/badge/OpenAI%20API-412991?style=for-the-badge&logo=openai&logoColor=white)
![RAG](https://img.shields.io/badge/RAG%20%26%20Embeddings-6A1B9A?style=for-the-badge)
![Express](https://img.shields.io/badge/Express-000000?style=for-the-badge&logo=express&logoColor=white)

Agente de Inteligência Artificial conversacional para atendimento clínico contextual via WhatsApp, construído com **busca vetorial híbrida (OpenAI Embeddings + Vector Store local)** e **fallback inteligente via GPT**.

---

## Resultados & Arquitetura Híbrida

- **40x mais rápido:** busca semântica por embeddings em `10–50ms` vs. `500–2000ms` de chamadas diretas ao LLM.
- **100x mais econômico:** redução drástica de custo por consulta combinando **Cache em Memória → Busca Vetorial (Similaridade de Cosseno) → Fallback GPT**.
- **Memória contextual & roteamento:** triagem automatizada, extração de intenção e transbordo para atendimento humano quando necessário.
- **Pronto para produção:** configuração de deploy incluída para **Railway** e **Render**.

> Detalhes técnicos da arquitetura de busca vetorial em [EMBEDDINGS_README.md](./EMBEDDINGS_README.md).

---

## Estrutura do Projeto

```text
agente-ia-rag-clinica/
├── bot.js                  # Orquestração conversacional, memória de contexto e integração WhatsApp
├── vector_store.js         # Motor de Embeddings (OpenAI) + busca por similaridade de cosseno (RAG)
├── test_vector_store.js    # Script de validação e testes da busca semântica
├── EMBEDDINGS_README.md    # Documentação detalhada da arquitetura de Embeddings & Vector Store
├── .env.example            # Modelo de variáveis de ambiente
├── railway.toml            # Configuração de deploy (Railway)
├── render.yaml             # Configuração de deploy (Render)
└── package.json            # Dependências Node.js
```

---

## Como Executar Localmente

```bash
# 1. Clone o repositório
git clone https://github.com/uservlrz/agente-ia-rag-clinica.git
cd agente-ia-rag-clinica

# 2. Instale as dependências
npm install

# 3. Configure as variáveis de ambiente
cp .env.example .env
# Preencha sua OPENAI_API_KEY no arquivo .env

# 4. Inicie o agente
npm start
```

---

## Privacidade & Segurança

> Versão de portfólio **100% sanitizada**: todas as chaves de API, sessões de autenticação, telefones reais e bases internas foram removidos/anonimizados.

---

**Desenvolvido por [Davi Valério](https://github.com/uservlrz)** • [LinkedIn](https://br.linkedin.com/in/davi-valerio)
