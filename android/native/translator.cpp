// The bridge between the app and Bergamot, Mozilla's translation engine.
#include <jni.h>

#include <condition_variable>
#include <cstring>
#include <exception>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "translator/service.h"
#include "translator/translation_model.h"

#ifdef ARM
#include "tensors/cpu/ruy_interface.h"
#endif

using namespace marian::bergamot;
using Model = std::shared_ptr<TranslationModel>;

namespace {

void fail(JNIEnv *env, const char *what) { env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), what); }

AlignedMemory aligned(JNIEnv *env, jobjectArray files, int index, size_t alignment) {
  auto bytes = static_cast<jbyteArray>(env->GetObjectArrayElement(files, index));
  const jsize size = env->GetArrayLength(bytes);
  AlignedMemory memory(static_cast<size_t>(size), alignment);
  env->GetByteArrayRegion(bytes, 0, size, reinterpret_cast<jbyte *>(memory.begin()));
  env->DeleteLocalRef(bytes);
  return memory;
}

std::string text(JNIEnv *env, jobjectArray list, int index) {
  auto bytes = static_cast<jbyteArray>(env->GetObjectArrayElement(list, index));
  std::string out(static_cast<size_t>(env->GetArrayLength(bytes)), '\0');
  env->GetByteArrayRegion(bytes, 0, static_cast<jsize>(out.size()), reinterpret_cast<jbyte *>(&out[0]));
  env->DeleteLocalRef(bytes);
  return out;
}

/** Weights are packed once and found again by their address, which a new model may inherit from a closed one. */
void forgetWeights() {
#ifdef ARM
  marian::cpu::integer::weightsGeneration().fetch_add(1);
#endif
}

}  // namespace

extern "C" {

JNIEXPORT jlong JNICALL Java_io_github_joekhsib_foqaa_Translator_start(JNIEnv *env, jclass, jint workers) {
  // A complaint from the engine becomes an exception instead of the end of the app.
  marian::setThrowExceptionOnAbort(true);
  try {
    AsyncService::Config config;
    config.numWorkers = static_cast<size_t>(workers);
    config.cacheSize = 0;
    config.logger.level = "off";
    return reinterpret_cast<jlong>(new AsyncService(config));
  } catch (const std::exception &error) {
    fail(env, error.what());
    return 0;
  }
}

/** `files` holds the model, its shortlist and one or two vocabularies. */
JNIEXPORT jlong JNICALL Java_io_github_joekhsib_foqaa_Translator_open(JNIEnv *env, jclass, jstring settings, jobjectArray files, jint workers) {
  const char *raw = env->GetStringUTFChars(settings, nullptr);
  const std::string config(raw);
  env->ReleaseStringUTFChars(settings, raw);
  try {
    MemoryBundle memory;
    memory.models.push_back(aligned(env, files, 0, 256));
    memory.shortlist = aligned(env, files, 1, 64);
    for (int index = 2; index < env->GetArrayLength(files); index++) {
      memory.vocabs.push_back(std::make_shared<AlignedMemory>(aligned(env, files, index, 64)));
    }
    if (memory.vocabs.size() == 1) memory.vocabs.push_back(memory.vocabs[0]);
    auto *model = new Model(std::make_shared<TranslationModel>(config, std::move(memory), static_cast<size_t>(workers)));
    forgetWeights();
    return reinterpret_cast<jlong>(model);
  } catch (const std::exception &error) {
    fail(env, error.what());
    return 0;
  }
}

/** Lines are UTF-8 both ways. Several threads may call this at once: their lines are shared out over the same workers. */
JNIEXPORT jobjectArray JNICALL Java_io_github_joekhsib_foqaa_Translator_translate(JNIEnv *env, jclass, jlong service, jlong model, jobjectArray lines) {
  const jsize count = env->GetArrayLength(lines);
  std::vector<std::string> answers(static_cast<size_t>(count));
  try {
    std::mutex lock;
    std::condition_variable done;
    jsize left = count;
    for (jsize index = 0; index < count; index++) {
      reinterpret_cast<AsyncService *>(service)->translate(
          *reinterpret_cast<Model *>(model), text(env, lines, index), [&, index](Response &&response) {
            std::lock_guard<std::mutex> hold(lock);
            answers[static_cast<size_t>(index)] = response.target.text;
            if (--left == 0) done.notify_one();
          });
    }
    std::unique_lock<std::mutex> hold(lock);
    done.wait(hold, [&] { return left == 0; });
  } catch (const std::exception &error) {
    fail(env, error.what());
    return nullptr;
  }
  jobjectArray out = env->NewObjectArray(count, env->FindClass("[B"), nullptr);
  for (jsize index = 0; index < count; index++) {
    const std::string &answer = answers[static_cast<size_t>(index)];
    jbyteArray bytes = env->NewByteArray(static_cast<jsize>(answer.size()));
    env->SetByteArrayRegion(bytes, 0, static_cast<jsize>(answer.size()), reinterpret_cast<const jbyte *>(answer.data()));
    env->SetObjectArrayElement(out, index, bytes);
    env->DeleteLocalRef(bytes);
  }
  return out;
}

JNIEXPORT void JNICALL Java_io_github_joekhsib_foqaa_Translator_close(JNIEnv *, jclass, jlong service, jlong model) {
  // The queue holds on to models it has finished with. Nothing is waiting in it when a model is closed.
  reinterpret_cast<AsyncService *>(service)->clear();
  delete reinterpret_cast<Model *>(model);
  forgetWeights();
}

}  // extern "C"
