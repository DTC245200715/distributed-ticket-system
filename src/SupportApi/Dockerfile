FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

# Sao chép file csproj và khôi phục thư viện trước để tận dụng Docker Layer Cache
COPY ["Contracts/DistributedTicketSystem.Contracts.csproj", "Contracts/"]
COPY ["SupportApi/DistributedTicketSystem.SupportApi.csproj", "SupportApi/"]
RUN dotnet restore "SupportApi/DistributedTicketSystem.SupportApi.csproj"

# Sao chép mã nguồn và publish bản Release
COPY Contracts/ Contracts/
COPY SupportApi/ SupportApi/
RUN dotnet publish "SupportApi/DistributedTicketSystem.SupportApi.csproj" -c Release -o /app/publish --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS final
WORKDIR /app
EXPOSE 8080
ENV ASPNETCORE_URLS=http://+:8080
COPY --from=build /app/publish .
ENTRYPOINT ["dotnet", "DistributedTicketSystem.SupportApi.dll"]
