FROM node:24.22.2-bookworm@sha256:6b9d4ea31e614e29f364bf75758458731eb1e105b80c99667438dd6b3fe262e0
WORKDIR /app
COPY updates/main.mjs updates/protocol.mjs ./updates/
USER node
ENV NODE_ENV=production
CMD ["node", "updates/main.mjs"]
