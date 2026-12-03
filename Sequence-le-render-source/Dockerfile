FROM node:24-alpine
WORKDIR /app
COPY --chown=node:node package.json server.mjs store.mjs manage.mjs admin-mfa.mjs ./
COPY --chown=node:node public ./public
RUN mkdir -p /app/data && chown node:node /app/data
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATABASE_PATH=/app/data/sequence.sqlite
USER node
EXPOSE 3000
CMD ["node", "server.mjs"]
