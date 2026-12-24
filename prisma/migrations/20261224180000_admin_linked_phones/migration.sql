-- Phones an admin links (one tap, after signing in on the phone) to approve
-- QR sign-ins on a computer. 90 days, or until removed in My Profile.
CREATE TABLE "admin_linked_phones" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "browser" TEXT,
    "os" TEXT,
    "ip_address" TEXT,
    "country" TEXT,
    "city" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ,
    "expires_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "admin_linked_phones_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "admin_linked_phones_token_hash_key" ON "admin_linked_phones"("token_hash");

-- CreateIndex
CREATE INDEX "idx_admin_linked_phone_user" ON "admin_linked_phones"("user_id");

-- AddForeignKey
ALTER TABLE "admin_linked_phones" ADD CONSTRAINT "admin_linked_phones_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
