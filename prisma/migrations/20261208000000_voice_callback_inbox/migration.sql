CREATE TABLE "VoiceCallback" (
    "providerId" TEXT NOT NULL,
    "callId" TEXT NOT NULL,
    "callerName" TEXT NOT NULL,
    "callbackNumber" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "preferredTime" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "handledAt" TIMESTAMP(3),

    CONSTRAINT "VoiceCallback_pkey" PRIMARY KEY ("providerId", "callId"),
    CONSTRAINT "VoiceCallback_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "VoiceCallback_providerId_createdAt_idx" ON "VoiceCallback"("providerId", "createdAt");
