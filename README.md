# Prep404 Exam, Question Bank, Practice & Roadmap Service (`prep404-exam-service`)

Standalone Prep404 microservice running on port `4042` behind `prep404-gateway` (`:4040`).

## Local Development
```bash
cp .env.example .env
npm install
npm run dev
```

## Production Build & Docker
```bash
npm run build
docker build -t prep404-exam-service:latest .
```

## Health Check
`GET http://localhost:4042/health`
