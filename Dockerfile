# Stage 1: vendor CesiumJS so the image is self-contained (works offline,
# no ion token, no CDN needed at runtime).
FROM node:22-bookworm-slim AS weblibs
WORKDIR /build
RUN npm install --no-audit --no-fund cesium@1.148.1 chart.js@4.6.3 leaflet@1.9.4

# Stage 2: Python backend server + frontend webapp + data.
FROM python:3.14-slim
WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY backend ./backend
COPY frontend ./frontend
COPY generator/missionviz_msgs ./generator/missionviz_msgs
COPY generator/missionviz ./generator/missionviz
COPY generator/cases/launch/*.bag ./generator/cases/launch/
COPY --from=weblibs /build/node_modules/cesium/Build/Cesium ./frontend/cesium
COPY --from=weblibs /build/node_modules/chart.js/dist/chart.umd.js ./frontend/chartjs/chart.umd.js
COPY --from=weblibs /build/node_modules/leaflet/dist/leaflet.js ./frontend/leaflet/leaflet.js
COPY --from=weblibs /build/node_modules/leaflet/dist/leaflet.css ./frontend/leaflet/leaflet.css
COPY --from=weblibs /build/node_modules/leaflet/dist/images ./frontend/leaflet/images

EXPOSE 8000
CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000"]
