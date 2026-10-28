FROM node:22-slim

ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0
ENV ECLIPSE_DB=/data/eclipse.db

WORKDIR /app
COPY package.json ./
COPY schema.sql ./
COPY src ./src
COPY public ./public

RUN mkdir -p /data && chown -R node:node /data

USER node
VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
