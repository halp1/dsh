package dev.haelp.dsh.work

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
import dev.haelp.dsh.data.ApiException
import dev.haelp.dsh.data.NotPairedException
import dev.haelp.dsh.dsh
import java.io.IOException
import java.util.concurrent.TimeUnit

private val ONLINE = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

/** Sends queued prompts in order, as soon as there is a connection and the host answers. */
class OutboxWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext.dsh
        while (true) {
            val item = app.outbox.items.value.firstOrNull { it.error == null } ?: return Result.success()
            try {
                app.api.prompt(app.outbox.request(item))
                app.outbox.remove(item.id)
            } catch (error: ApiException) {
                if (!error.permanent) return Result.retry()
                app.outbox.setError(item.id, error.message)
                app.notifier.showRefused(item)
            } catch (_: NotPairedException) {
                // Pairing again starts this worker again.
                app.notifier.showUnpaired()
                return Result.success()
            } catch (_: IOException) {
                return Result.retry()
            }
        }
    }

    companion object {
        /** Restarts a delivery in progress, which is safe because the host recognizes a repeated request id. */
        fun enqueue(context: Context) {
            val request = OneTimeWorkRequestBuilder<OutboxWorker>()
                .setConstraints(ONLINE)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork("outbox", ExistingWorkPolicy.REPLACE, request)
        }
    }
}

/** Gives the host this phone's push endpoint. */
class SubscribeWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = try {
        applicationContext.dsh.push.upload()
        Result.success()
    } catch (_: NotPairedException) {
        Result.success()
    } catch (error: ApiException) {
        if (error.permanent) Result.failure() else Result.retry()
    } catch (_: IOException) {
        Result.retry()
    }

    companion object {
        fun enqueue(context: Context) {
            val request = OneTimeWorkRequestBuilder<SubscribeWorker>().setConstraints(ONLINE).build()
            WorkManager.getInstance(context).enqueueUniqueWork("subscribe", ExistingWorkPolicy.REPLACE, request)
        }
    }
}

/** Refreshes the cached sessions and renews the push registration. */
class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext.dsh
        return try {
            val summary = app.sync.refresh()
            summary.vapidPublicKey?.let(app.push::register)
            app.sync.prefetch(summary)
            Result.success()
        } catch (_: IOException) {
            // The next push or the next period tries again.
            Result.success()
        }
    }

    companion object {
        fun schedule(context: Context) {
            val request = PeriodicWorkRequestBuilder<SyncWorker>(1, TimeUnit.HOURS).setConstraints(ONLINE).build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork("sync", ExistingPeriodicWorkPolicy.UPDATE, request)
        }

        fun runSoon(context: Context) {
            val request = OneTimeWorkRequestBuilder<SyncWorker>()
                .setConstraints(ONLINE)
                .setInitialDelay(5, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork("sync-soon", ExistingWorkPolicy.REPLACE, request)
        }

        fun cancel(context: Context) {
            val manager = WorkManager.getInstance(context)
            listOf("sync", "sync-soon", "subscribe", "outbox").forEach(manager::cancelUniqueWork)
        }
    }
}
