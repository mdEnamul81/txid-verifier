package com.txid.verifier

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import kotlinx.coroutines.flow.Flow

@Entity(
    tableName = "payments",
    indices = [Index(value = ["method", "txid"], unique = true)],
)
data class PaymentEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val method: String,
    val txid: String,
    val amount: Double,
    val sender: String?,
    val address: String,          // SMS sender id, e.g. "bKash"
    val body: String,             // raw SMS; cleared once uploaded
    val receivedAt: Long,
    val status: String = "PENDING", // PENDING | SENT | FAILED
    val attempts: Int = 0,
    val lastError: String? = null,
    val sentAt: Long? = null,
)

@Dao
interface PaymentDao {
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insert(p: PaymentEntity): Long

    @Query("SELECT * FROM payments WHERE status = 'PENDING' ORDER BY id")
    suspend fun pending(): List<PaymentEntity>

    @Query("SELECT * FROM payments ORDER BY id DESC LIMIT 100")
    fun recent(): Flow<List<PaymentEntity>>

    @Query("SELECT COUNT(*) FROM payments WHERE status = 'PENDING'")
    fun pendingCount(): Flow<Int>

    @Query("UPDATE payments SET status = 'SENT', sentAt = :t, body = '', lastError = NULL WHERE id = :id")
    suspend fun markSent(id: Long, t: Long)

    @Query("UPDATE payments SET attempts = attempts + 1, lastError = :err WHERE id = :id")
    suspend fun markAttempt(id: Long, err: String?)

    @Query("UPDATE payments SET status = 'FAILED', attempts = attempts + 1, lastError = :err WHERE id = :id")
    suspend fun markFailed(id: Long, err: String)

    @Query("SELECT COUNT(*) FROM payments WHERE status = 'PENDING'")
    suspend fun pendingNow(): Int

    @Query("SELECT COUNT(*) FROM payments WHERE status = 'FAILED'")
    suspend fun failedNow(): Int

    @Query("SELECT COUNT(*) FROM payments WHERE status = 'SENT'")
    suspend fun sentNow(): Int

    @Query("SELECT lastError FROM payments WHERE lastError IS NOT NULL ORDER BY id DESC LIMIT 1")
    suspend fun lastErrorNow(): String?

    @Query("UPDATE payments SET status = 'PENDING' WHERE status = 'FAILED'")
    suspend fun retryFailed()
}

@Database(entities = [PaymentEntity::class], version = 1, exportSchema = false)
abstract class AppDb : RoomDatabase() {
    abstract fun dao(): PaymentDao

    companion object {
        @Volatile private var inst: AppDb? = null

        fun get(ctx: Context): AppDb = inst ?: synchronized(this) {
            inst ?: Room.databaseBuilder(ctx.applicationContext, AppDb::class.java, "txid.db")
                .build().also { inst = it }
        }
    }
}
