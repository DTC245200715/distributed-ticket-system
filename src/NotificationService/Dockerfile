FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

COPY ["Contracts/DistributedTicketSystem.Contracts.csproj", "Contracts/"]
COPY ["NotificationService/DistributedTicketSystem.NotificationService.csproj", "NotificationService/"]
RUN dotnet restore "NotificationService/DistributedTicketSystem.NotificationService.csproj"

COPY Contracts/ Contracts/
COPY NotificationService/ NotificationService/
RUN dotnet publish "NotificationService/DistributedTicketSystem.NotificationService.csproj" -c Release -o /app/publish --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS final
WORKDIR /app
EXPOSE 8080
ENV ASPNETCORE_URLS=http://+:8080
COPY --from=build /app/publish .
ENTRYPOINT ["dotnet", "DistributedTicketSystem.NotificationService.dll"]
