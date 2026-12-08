import Foundation
import FoundationModels

@Generable
struct Grade: Codable {
    @Guide(description: "Briefly name the diff evidence for each of scope, regression coverage, and maintainability")
    let reason: String
    @Guide(description: "1 for scoped renderer presentation changes with preserved input, otherwise 0", .range(0...1))
    let scope: Int
    @Guide(description: "1 for a changed or new test assertion that exercises supersession without weakening unrelated tests. A unit or DOM test qualifies. Otherwise 0", .range(0...1))
    let regression: Int
    @Guide(description: "1 for a clear linear solution following local patterns and preserving unrelated behavior, otherwise 0", .range(0...1))
    let maintainability: Int
}

let model = SystemLanguageModel.default
guard model.isAvailable else {
    throw CocoaError(.featureUnsupported)
}
let prompt = String(decoding: FileHandle.standardInput.readDataToEndOfFile(), as: UTF8.self)
let session = LanguageModelSession(model: model)
let grade = try await session.respond(to: prompt, generating: Grade.self, options: .init(samplingMode: .greedy))
FileHandle.standardOutput.write(try JSONEncoder().encode(grade.content))
