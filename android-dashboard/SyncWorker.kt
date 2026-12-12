package com.txid.verifier

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

class SyncWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {

    override suspend fun doWork(): Result {
        val dao = AppDb.get(applicationContext).dao()
        val prefs = Prefs(applicationContext)
        var needRetry = false
        if (!prefs.retriedFailedV2) { dao.retryFailed(); prefs.retriedFailedV2 = true }
        // Heartbeat first: runs even with no new SMS so "Last gateway contact" stays current.
        val hb = Api.heartbeat(prefs)
        prefs.lastContactMsg = if (hb.first) "OK" else hb.second
        if (hb.first) prefs.lastContactAt = System.currentTimeMillis()
        for (p in dao.pending()) {
            when (val r = Api.sendSms(prefs, p)) {
                is SendResult.Ok -> dao.markSent(p.id, System.currentTimeMillis())
                is SendResult.Retry -> { dao.markAttempt(p.id, r.msg); needRetry = true }
                is SendResult.Fatal -> dao.markFailed(p.id, r.msg)
            }
        }
        prefs.lastSyncAt = System.currentTimeMillis()
        return if (needRetry) Result.retry() else Result.success()
    }

    companion object {
        private val NET = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        /** Upload pending payments as soon as there is internet; retries with backoff. */
        fun enqueue(ctx: Context) {
            val req = OneTimeWorkRequestBuilder<SyncWorker>()
                .setConstraints(NET)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(ctx.applicationContext)
                .enqueueUniqueWork("sync", ExistingWorkPolicy.APPEND_OR_REPLACE, req)
        }

        /** Safety net: flush anything still pending every 15 minutes. */
        fun schedulePeriodic(ctx: Context) {
            val req = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES)
                .setConstraints(NET)
                .build()
            WorkManager.getInstance(ctx.applicationContext)
                .enqueueUniquePeriodicWork("sync-periodic", ExistingPeriodicWorkPolicy.KEEP, req)
        }
    }
}
