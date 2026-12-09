FROM nginx:alpine

# Cấu hình Nginx phục vụ Static Web App
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Sao chép toàn bộ tài nguyên giao diện Web
COPY index.html style.css app.js config.js /usr/share/nginx/html/

EXPOSE 80
