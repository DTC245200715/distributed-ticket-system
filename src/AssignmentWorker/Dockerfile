FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

COPY ["Contracts/DistributedTicketSystem.Contracts.csproj", "Contracts/"]
COPY ["AssignmentWorker/DistributedTicketSystem.AssignmentWorker.csproj", "AssignmentWorker/"]
RUN dotnet restore "AssignmentWorker/DistributedTicketSystem.AssignmentWorker.csproj"

COPY Contracts/ Contracts/
COPY AssignmentWorker/ AssignmentWorker/
RUN dotnet publish "AssignmentWorker/DistributedTicketSystem.AssignmentWorker.csproj" -c Release -o /app/publish --no-restore

FROM mcr.microsoft.com/dotnet/runtime:10.0 AS final
WORKDIR /app
COPY --from=build /app/publish .
ENTRYPOINT ["dotnet", "DistributedTicketSystem.AssignmentWorker.dll"]
