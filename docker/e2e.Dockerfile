FROM mcr.microsoft.com/playwright:v1.66.0-noble
WORKDIR /tests
COPY e2e/package.json e2e/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY e2e/ ./
CMD ["npm", "test"]
