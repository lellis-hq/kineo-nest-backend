CREATE UNIQUE INDEX "placement_one_active_per_listing" ON "placement"("listingId") WHERE ("status" = 'ACTIVE');
